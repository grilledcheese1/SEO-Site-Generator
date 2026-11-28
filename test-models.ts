import { Anthropic } from "@anthropic-ai/sdk";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const models = [
 "claude-3-haiku-20240307",
 "claude-3-5-haiku-20241022",
 "claude-3-5-sonnet-20240620",
 "claude-3-5-sonnet-20241022",
 "claude-3-7-sonnet-20250219",
];

async function testModels() {
 for (const model of models) {
 console.log(`Testing ${model}...`);
 try {
 await anthropic.messages.create({
 model,
 messages: [{ role: "user", content: "Hello" }],
 max_tokens: 10,
 });
 console.log(` Success for ${model}`);
 return; // Exit on first success
 } catch (e: any) {
 console.error(` Failed: ${model} - ${e.status} ${e.error?.error?.type || e.type}`);
 }
 }
}

testModels();
