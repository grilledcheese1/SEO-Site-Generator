# SEO Web Optimizer (Rankify) — Overview, Guarantees, Scope & Roadmap

_Snapshot: 2026-11-22, branch `MergingPipelines` (last commit `4831118`). Generated from a full read of the repo; status claims below are from code inspection, not from running the build or tests._

## 1. What this project is

A pipeline that takes a **public website URL** plus a style request (theme style, tone, SEO goals) and produces a **downloadable, SEO-optimized HTML theme (ZIP)** populated with that site's real content.

Flow: `fetch URL → parse (Cheerio) → classify blocks (Claude Haiku) → generate theme (Claude Sonnet) → extract/optimize SEO → inject SEO into <head> → compile HTML → ZIP → S3 → presigned URL`.

Branded "Rankify LLC" (`resources/HEADER.txt`: proprietary). `package.json` name is still `mchazlettlawfirm` — a leftover.

### Two codebases merged on this branch
1. **Legacy: McHazlett Law Firm static-site SSR** — `app/(site)/*`, `components/*`, `lib/content`, `lib/theme/siteTheme.ts`, `lib/seo/{canonical,jsonld,metadataDefaults}.ts`, `content/site.json`. Renders content ingested from mchazlettlawfirm.com. Documented in `README.md`, `components/README.md`, `lib/seo/README.md`.
2. **New: SaaS pipeline (the branch's focus)** — `lib/{parser,ai,seo,mapping,output,queue,cache,db,validation}`, `app/api/*`, `scripts/worker.ts`, `prisma/`, `infrastructure/*.tf`, `Dockerfile`.

## 2. Architecture

| Layer | Implementation | Files |
|---|---|---|
| Web/API | Next.js 16 App Router, React 19, Tailwind 4 | `app/api/{parse,classify,map,theme,seo,generate,output}/route.ts` |
| Parsing | Cheerio, noise removal, section extraction, SPA warning flag | `lib/parser/*` |
| AI | Anthropic SDK; Haiku (`claude-haiku-4-5-20251001`) classifies, Sonnet (`claude-sonnet-4-6`) builds theme | `lib/ai/*` |
| Cache | Redis (ioredis), fail-open; TTL 24h parse/classify, 7d themes | `lib/cache/*` |
| DB | Postgres via Prisma: `User(tier)`, `Job(status)`, `CachedTemplate` | `prisma/schema.prisma`, `lib/db/*` |
| Queue | SQS FIFO, long-poll worker; group = userId, dedup = jobId | `lib/queue/*`, `scripts/worker.ts` |
| SEO | Length-bound title (≤60) / description (≤155), forced injection | `lib/seo/{extractor,optimizer,injector}.ts` |
| Output | compile → JSZip → S3 → 1h presigned URL | `lib/output/*` |
| Validation | Zod schemas at boundaries | `lib/validation/*` |
| Infra (Terraform) | ECS Fargate, RDS PG15, ElastiCache Redis 7, SQS FIFO, S3 (private, 7-day expiry), Secrets Manager | `infrastructure/*.tf` |

## 3. What it guarantees (as implemented)

- **Input validation** at API and queue boundaries (Zod; worker rejects malformed SQS messages).
- **SEO head is forced**: `injectSEO` always sets `<title>` and meta description regardless of what the LLM emitted. Lengths are clamped (Lighthouse-style limits).
- **Cache failures never break the pipeline** (Redis errors → treated as miss).
- **Per-user ordering and de-duplication** at the queue level (FIFO group/dedup IDs).
- **Outputs are private**: S3 public access blocked; delivery only via 1-hour presigned URL; objects expire after 7 days.
- **Secrets are not in code**: Terraform pulls from Secrets Manager; `.env*` is gitignored.
- **LLM failure degrades**: classifier falls back to unclassified blocks; theme failure marks the job `FAILED`.

### What it does NOT guarantee (read before promising anything to users)
- **No Lighthouse 100 guarantee** — the optimizer only truncates title/description. The code comment claims a 100 score; nothing verifies it.
- **No HTML safety guarantee** — LLM-generated HTML is not sanitized (`sanitize-html` is installed but unused in the pipeline), and `injectSEO` does not escape title/description (an attacker-controlled page title can inject markup).
- **No SSRF protection** — the worker and `/api/parse` fetch arbitrary user-supplied URLs with no private-IP/metadata-endpoint blocking.
- **No auth/tier enforcement** — `/api/theme` trusts a client-supplied `tier`.
- **No exactly-once** — failed jobs are never retried or DLQ'd (see gaps).

## 4. Scope

**In scope:** URL → themed HTML/ZIP generation; SEO metadata optimization; tiered access (FREE = cached DB template, PRO = custom Sonnet generation); async job processing on AWS.

**Not (yet) in scope / undefined:** user accounts & auth, billing for tiers, multi-page site generation (only one URL/page per job), image/asset handling in ZIP (placeholder `style.css`/`main.js`), a job-status UI, template library population, observability.

## 5. Roadmap status

### Completed (code exists)
- [x] Cheerio parser with semantic section extraction + SPA warning (`lib/parser`)
- [x] Haiku block classifier with Redis caching
- [x] Sonnet theme generator with caching and JSON extraction
- [x] SEO extract → optimize → inject → compile chain
- [x] ZIP + S3 upload + presigned URL
- [x] Prisma schema + job/template data access
- [x] SQS producer/consumer + worker entrypoint + Dockerfile
- [x] Terraform for ECS/RDS/Redis/SQS/S3/Secrets (draft)
- [x] Stateless API routes for each stage (parse/classify/map/theme/seo/output)
- [x] Slot-filler/mapping layer for template mode (`{{block.field}}`)
- [x] Local end-to-end script `test-pipeline.ts` (logs show runs against nccoftexas.com; earlier model-name 404s were resolved by moving to current model IDs)

### Not completed / known gaps (highest priority first)
1. **No job submission path.** `enqueueThemeJob`, `createJob`, `getJobById` are defined but never called. `/api/generate` is still a scaffold that returns a prompt preview (references abandoned "Puter" LLM). The worker therefore has nothing to consume in practice.
2. **No job-status/polling endpoint or UI**; `ThemePreview.tsx` expects `data.html`, which no route returns.
3. **Security hardening**: SSRF guard, HTML sanitization of LLM output, escaping in `injectSEO`, rate limiting, real auth, server-side tier lookup.
4. **Failure handling**: on pipeline error the message is not deleted but the job is set `FAILED` — SQS will redeliver after the visibility timeout (180s) and re-run a "FAILED" job forever. Need DLQ + `maxReceiveCount`, or delete-on-permanent-failure. Malformed payloads are also never deleted. Also no heartbeat if a job exceeds the 180s visibility timeout.
5. **Infra incomplete/broken**: `ecs.tf` references undefined resources (`module.vpc`, `aws_ecr_repository`, `aws_lb_target_group`, `aws_security_group.*`, IAM roles, `aws_secretsmanager_secret.db_url`); image string has an escaped `\${...}` literal; ECS runs only the Next.js container while the `Dockerfile` CMD starts the worker (no worker task/service); no IAM permissions for SQS/S3 on the task role; `.fifo` + `content_based_deduplication` interplay with explicit dedup IDs untested; RDS `skip_final_snapshot = true`.
6. **Legacy/new code collision**: `content/read.ts` and legacy pages rely on `siteContentSchema` (exists) but `README.md` scripts `ingest`, `seo-audit`, `sitemap` **no longer exist** in `package.json`/`scripts/` (only `worker.ts`). `npm run build` per old README would fail. Decide: keep, split out, or delete the law-firm site.
7. **Parser quality**: `extractContactSignals` regexes look corrupted (dots where character classes should be — phones/addresses won't match). `lib/seo/optimizer` truncates mid-word; classifier schema types (`hero|text|list|cta`) disagree with the prompt's labels (`features|testimonials|footer|navigation|general_text`), so the Zod `.catch` silently coerces most to `text`.
8. **Classifier limits**: single call with `max_tokens: 2000` and no batching; long pages truncate (test script slices to 5 blocks to dodge this).
9. **Model IDs hard-coded** in `classifier.ts` and `theme-generator.ts`; `router.ts` default differs. Centralize in config.
10. **Tests**: none (no `tests/` dir, no test script) despite the "TDD / run tests" repo rules. `test-*.ts` and `*.log` files are ad-hoc.
11. **Repo hygiene**: build/lint/tsc output files (`build_final*.txt`, `lint_final*.txt`, `tsc_*`, `test-*.log`) are committed in the root, contrary to CLAUDE.md file-organization rules; `build_final.txt` is a Windows-origin log (project was moved from Windows). Nearly every file shows as modified in `git status` — likely CRLF line-ending churn; add `.gitattributes`. `.claude/`, `.claude-flow/` and `.mcp.json` are claude-flow tooling; `.mcp.json` uses `cmd /c` (Windows-only) so the MCP server fails to start on macOS.
12. **Tier gating, template library, `CachedTemplate` seeding** — FREE tier path returns an empty fallback unless templates are pre-seeded.
13. **Rendering gaps**: `Prisma client` is a devDependency but needed at runtime/Docker (`npm ci` includes dev deps here, so OK, but prod images should prune carefully).
14. **Observability/cost controls**: no token/cost tracking, `prisma` logs every query.

### Suggested next milestones
1. **M1 – Make it run end-to-end:** real `/api/generate` (validate → `createJob` → `enqueueThemeJob`), `/api/jobs/[id]` status endpoint, fix `ThemePreview`, run worker locally against SQS/LocalStack.
2. **M2 – Make it safe:** SSRF guard, sanitize + escape, auth + server-side tier, rate limits, DLQ/retry policy.
3. **M3 – Make it deployable:** finish Terraform (VPC, ALB, ECR, IAM, SGs, worker service), CI build/test/lint.
4. **M4 – Make it good:** fix classifier taxonomy, chunked classification, parser regexes, tests, template library for FREE tier.
5. **M5 – Decide the legacy site's fate** and rename the package.

## 6. Documentation map

| Doc | Covers |
|---|---|
| `README.md` | Legacy law-firm site ingestion/SEO env vars (**stale** for the SaaS pipeline) |
| `components/README.md` | Legacy rendering components |
| `lib/seo/README.md` | `canonical.ts`, `jsonld.ts` |
| `CLAUDE.md` (root + parent) | claude-flow V3 agent/swarm rules and repo conventions |
| `.claude-flow/CAPABILITIES.md` | claude-flow tooling capabilities (not project docs) |
| `docs/PROJECT_OVERVIEW_AND_ROADMAP.md` | **This file** — keep the roadmap section updated |
