import "dotenv/config";
import { parsePage } from "./lib/parser";
import { classifyBlocks } from "./lib/ai/classifier";
import { generateTheme } from "./lib/ai/theme-generator";
import { extractSEO } from "./lib/seo/extractor";
import { optimizeSEO } from "./lib/seo/optimizer";
import { compileHtml } from "./lib/output/compiler";
import { createZipBuffer } from "./lib/output/zipper";
import { uploadToS3AndGetUrl } from "./lib/output/s3";

async function runTest() {
  console.log("Starting Local Pipeline Test...");

  const targetUrl = "https://www.nccoftexas.com";
  console.log(`\n1. Fetching URL: ${targetUrl}`);

  const response = await fetch(targetUrl);
  const html = await response.text();

  console.log("\n2. Parsing HTML with Cheerio...");
  const parsedData = parsePage(html, targetUrl);
  console.log(`   Found ${parsedData.content.sections.length} semantic blocks.`);

  console.log("\n3. Calling Anthropic (Claude Haiku) to classify blocks...");
  // Limit to 5 blocks for testing so the AI doesn't hit the massive token output limit
  const testBlocks = parsedData.content.sections.slice(0, 5);
  const classifiedBlocks = await classifyBlocks(targetUrl, testBlocks);
  console.log(`   Successfully classified ${classifiedBlocks.length} blocks.`);

  console.log("\n4. Calling Anthropic (Claude Sonnet) to generate the final theme...");
  const themeStyle = "Modern SaaS with glassmorphism";
  const tone = "Professional and persuasive";
  const seoGoals = "High conversion rate, fast loading";

  const generatedTheme = await generateTheme(classifiedBlocks, themeStyle, tone, seoGoals);
  if (!generatedTheme) throw new Error("Theme generation returned null — check Sonnet response");
  console.log("   Theme generated.");

  console.log("\n5. Extracting and optimizing SEO metadata...");
  const rawSeo = extractSEO(parsedData);
  const optimizedSeo = optimizeSEO(rawSeo);
  console.log(`   Title: "${optimizedSeo.title}"`);
  console.log(`   Description: "${optimizedSeo.description.substring(0, 80)}..."`);

  console.log("\n6. Compiling final HTML...");
  const finalHtml = compileHtml(generatedTheme.head, generatedTheme.body, optimizedSeo);
  console.log(`   HTML size: ${(finalHtml.length / 1024).toFixed(1)} KB`);

  console.log("\n7. Creating ZIP archive...");
  const zipBuffer = await createZipBuffer(finalHtml);
  console.log(`   ZIP size: ${(zipBuffer.length / 1024).toFixed(1)} KB`);

  console.log("\n8. Uploading to S3...");
  const downloadUrl = await uploadToS3AndGetUrl(zipBuffer, "test-output.zip");

  console.log("\n========================================");
  console.log("PIPELINE COMPLETE");
  console.log("========================================");
  console.log(`Download URL:\n${downloadUrl}`);
  console.log("========================================\n");
}

runTest().catch(err => {
  console.error("\nPIPELINE FAILED:", err);
  process.exit(1);
});
