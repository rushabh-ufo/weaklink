import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { NarrativePromptRequest } from './ai-risk-analysis-prompt.builder';

/**
 * Abstraction over "send a prompt, get text back" so `AiRiskAnalysisService`
 * can be unit-tested without a real Bedrock endpoint, and so the model
 * provider is swappable without touching the service or prompt logic.
 */
export interface NarrativeModelClient {
  generate(request: NarrativePromptRequest): Promise<string>;
}

const ANTHROPIC_BEDROCK_MESSAGES_VERSION = 'bedrock-2023-05-31';
const DEFAULT_MAX_TOKENS = 2000;
/** Low temperature: this is an analytical/explanatory task grounded in fixed facts, not creative writing. */
const DEFAULT_TEMPERATURE = 0.2;

/**
 * Calls one pinned Bedrock model (an Anthropic Claude model, using the
 * Messages API request/response shape Bedrock exposes for that model
 * family) with a system + user prompt and returns the raw text content.
 * Per docs/design/DESIGN.md §8, only this client holds `bedrock:InvokeModel`
 * permissions in the deployed system, scoped to one pinned model ARN.
 */
export class BedrockNarrativeClient implements NarrativeModelClient {
  constructor(
    private readonly modelId: string,
    private readonly client: BedrockRuntimeClient = new BedrockRuntimeClient({}),
  ) {}

  async generate(request: NarrativePromptRequest): Promise<string> {
    const command = new InvokeModelCommand({
      modelId: this.modelId,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        anthropic_version: ANTHROPIC_BEDROCK_MESSAGES_VERSION,
        max_tokens: DEFAULT_MAX_TOKENS,
        temperature: DEFAULT_TEMPERATURE,
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
      }),
    });

    const response = await this.client.send(command);
    if (!response.body) {
      throw new Error('Bedrock response contained no body.');
    }

    const payload = JSON.parse(Buffer.from(response.body).toString('utf-8')) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = payload.content?.find((block) => typeof block.text === 'string')?.text;
    if (!text || text.trim().length === 0) {
      throw new Error('Bedrock response contained no text content.');
    }
    return text;
  }
}
