import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { BedrockNarrativeClient } from '../../../../src/services/ai-risk-analysis/bedrock-narrative.client';

function mockClient(sendImpl: (command: unknown) => unknown) {
  const client = new BedrockRuntimeClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function bodyOf(payload: unknown) {
  return new TextEncoder().encode(JSON.stringify(payload));
}

describe('BedrockNarrativeClient', () => {
  it('invokes the pinned model with a system + user message and returns the text content', async () => {
    let capturedCommand: InvokeModelCommand | undefined;
    const client = mockClient((command) => {
      capturedCommand = command as InvokeModelCommand;
      return Promise.resolve({ body: bodyOf({ content: [{ type: 'text', text: '{"summary":"hi"}' }] }) });
    });

    const narrativeClient = new BedrockNarrativeClient('anthropic.claude-3-haiku-20240307-v1:0', client);
    const text = await narrativeClient.generate({ system: 'system-prompt', user: 'user-prompt' });

    expect(text).toBe('{"summary":"hi"}');
    expect(capturedCommand?.input.modelId).toBe('anthropic.claude-3-haiku-20240307-v1:0');
    const requestBody = JSON.parse(capturedCommand!.input.body as string);
    expect(requestBody.system).toBe('system-prompt');
    expect(requestBody.messages).toEqual([{ role: 'user', content: 'user-prompt' }]);
  });

  it('throws when the response has no body', async () => {
    const client = mockClient(() => Promise.resolve({}));
    const narrativeClient = new BedrockNarrativeClient('model-id', client);
    await expect(narrativeClient.generate({ system: 's', user: 'u' })).rejects.toThrow(/no body/);
  });

  it('throws when the response content has no text block', async () => {
    const client = mockClient(() => Promise.resolve({ body: bodyOf({ content: [] }) }));
    const narrativeClient = new BedrockNarrativeClient('model-id', client);
    await expect(narrativeClient.generate({ system: 's', user: 'u' })).rejects.toThrow(/no text content/);
  });

  it('throws when the text content is blank', async () => {
    const client = mockClient(() => Promise.resolve({ body: bodyOf({ content: [{ type: 'text', text: '   ' }] }) }));
    const narrativeClient = new BedrockNarrativeClient('model-id', client);
    await expect(narrativeClient.generate({ system: 's', user: 'u' })).rejects.toThrow(/no text content/);
  });
});
