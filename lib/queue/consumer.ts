import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from "@aws-sdk/client-sqs";
import { jobMessageSchema } from "../validation/schemas";
import { updateJobStatus } from "../db/jobs";
import { parsePage } from "../parser";
import { classifyBlocks } from "../ai/classifier";
import { generateTheme } from "../ai/theme-generator";
import { extractSEO } from "../seo/extractor";
import { optimizeSEO } from "../seo/optimizer";
import { compileHtml } from "../output/compiler";
import { createZipBuffer } from "../output/zipper";
import { uploadToS3AndGetUrl } from "../output/s3";

const sqsClient = new SQSClient({
    region: process.env.AWS_REGION || "us-east-1",
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || "",
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "",
    }
});

const QUEUE_URL = process.env.SQS_QUEUE_URL || "";

/**
 * Starts a Long Polling (20s) SQS receive loop processing messages one by one.
 * Orchestrates the full pipeline: fetch → parse → classify → theme → SEO → compile → S3.
 */
export async function startConsumerWorker() {
    if (!QUEUE_URL) {
        console.warn("SQS_QUEUE_URL missing. Consumer exiting.");
        return;
    }

    console.log("Starting SQS consumer worker with 20s long polling...");

    while (true) {
        try {
            const receiveCommand = new ReceiveMessageCommand({
                QueueUrl: QUEUE_URL,
                MaxNumberOfMessages: 1,
                WaitTimeSeconds: 20
            });

            const response = await sqsClient.send(receiveCommand);

            if (response.Messages && response.Messages.length > 0) {
                for (const message of response.Messages) {
                    if (!message.Body || !message.ReceiptHandle) continue;

                    console.log("Received Job:", message.Body);

                    let jobContext;
                    try {
                        const rawBody = JSON.parse(message.Body);
                        jobContext = jobMessageSchema.parse(rawBody);
                    } catch (e) {
                        console.error("Malformed queue payload. Fails validation bounds.", e);
                        continue;
                    }

                    try {
                        // 1. Mark Processing
                        await updateJobStatus(jobContext.jobId, "PROCESSING");

                        console.log(`[Worker] Orchestrating pipeline for Job: ${jobContext.jobId}, URL: ${jobContext.url}`);

                        // 2. Fetch and parse the target URL
                        const fetchResponse = await fetch(jobContext.url, { headers: { "User-Agent": "SEO-Bot/1.0" } });
                        if (!fetchResponse.ok) throw new Error(`Failed to fetch ${jobContext.url} (HTTP ${fetchResponse.status})`);
                        const html = await fetchResponse.text();
                        const parsedPage = parsePage(html, jobContext.url);

                        // 3. Classify blocks with Claude Haiku
                        const classifiedBlocks = await classifyBlocks(jobContext.url, parsedPage.content.sections);

                        // 4. Generate theme with Claude Sonnet
                        const { themeStyle, tone, seoGoals } = jobContext.themeRequest;
                        const theme = await generateTheme(classifiedBlocks, themeStyle, tone, seoGoals);
                        if (!theme) throw new Error("Theme generation returned null — Sonnet response could not be parsed as JSON");

                        // 5. Extract and optimize SEO from parsed page metadata
                        const rawSeo = extractSEO(parsedPage);
                        const optimizedSeo = optimizeSEO(rawSeo);

                        // 6. Compile final HTML (compileHtml calls injectSEO internally)
                        const finalHtml = compileHtml(theme.head, theme.body, optimizedSeo);

                        // 7. Package into ZIP and upload to S3
                        const zipBuffer = await createZipBuffer(finalHtml);
                        const downloadUrl = await uploadToS3AndGetUrl(zipBuffer, `${jobContext.jobId}.zip`);

                        // 8. Mark Complete and purge message
                        await updateJobStatus(jobContext.jobId, "COMPLETE", downloadUrl);

                        await sqsClient.send(new DeleteMessageCommand({
                            QueueUrl: QUEUE_URL,
                            ReceiptHandle: message.ReceiptHandle
                        }));

                        console.log(`[Worker] Job ${jobContext.jobId} completed. Download: ${downloadUrl}`);

                    } catch (jobError) {
                        console.error("Job Pipeline Execution Failed:", jobError);
                        await updateJobStatus(jobContext.jobId, "FAILED");
                    }
                }
            }
        } catch(err) {
            console.error("SQS Receive Error:", err);
            await new Promise(r => setTimeout(r, 5000));
        }
    }
}
