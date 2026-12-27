import AdmZip from 'adm-zip';
import { LambdaClient, GetFunctionCommand } from '@aws-sdk/client-lambda';
import { SourceCodeDependencyResolver } from '../../../../src/services/dependencies/source-code-dependency.resolver';
import { OutboundResolverContext } from '../../../../src/services/dependencies/outbound-dependency-resolver';

function mockLambdaClient(sendImpl: (command: unknown) => unknown) {
  const client = new LambdaClient({ region: 'us-east-1' });
  jest.spyOn(client, 'send').mockImplementation(sendImpl as never);
  return client;
}

function baseContext(overrides: Partial<OutboundResolverContext> = {}): OutboundResolverContext {
  return {
    functionArn: 'arn:aws:lambda:us-east-1:123456789012:function:my-fn',
    functionName: 'my-fn',
    executionRoleArn: 'arn:aws:iam::123456789012:role/my-fn-role',
    environmentVariables: {},
    codeSizeBytes: 1024,
    packageType: 'Zip',
    ...overrides,
  };
}

function buildZip(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [path, content] of Object.entries(files)) {
    zip.addFile(path, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

function lambdaClientResolvingLocation(location = 'https://example-bucket.s3.amazonaws.com/package.zip') {
  return mockLambdaClient((command) => {
    if (command instanceof GetFunctionCommand) {
      return Promise.resolve({ Code: { Location: location } });
    }
    throw new Error('unexpected command');
  });
}

describe('SourceCodeDependencyResolver', () => {
  it('skips container image functions without calling any API', async () => {
    const client = lambdaClientResolvingLocation();
    const download = jest.fn();
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext({ packageType: 'Image' }));

    expect(records).toEqual([]);
    expect(client.send).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('skips analysis when the known package size already exceeds the configured limit', async () => {
    const client = lambdaClientResolvingLocation();
    const download = jest.fn();
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 100, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext({ codeSizeBytes: 200 }));

    expect(records).toEqual([]);
    expect(client.send).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('returns an empty array when GetFunction fails', async () => {
    const client = mockLambdaClient(() => Promise.reject(new Error('AccessDenied')));
    const download = jest.fn();
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
    expect(download).not.toHaveBeenCalled();
  });

  it('returns an empty array when the function has no deployment package location (e.g. still being created)', async () => {
    const client = mockLambdaClient(() => Promise.resolve({ Code: {} }));
    const download = jest.fn();
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
    expect(download).not.toHaveBeenCalled();
  });

  it('returns an empty array (without throwing) when the download fails', async () => {
    const client = lambdaClientResolvingLocation();
    const download = jest.fn().mockRejectedValue(new Error('network error'));
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });

  it('returns an empty array (without throwing) when the downloaded buffer is not a valid zip', async () => {
    const client = lambdaClientResolvingLocation();
    const download = jest.fn().mockResolvedValue(Buffer.from('not a zip file'));
    const resolver = new SourceCodeDependencyResolver(client, { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 }, download);

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });

  it('scans analyzable files and reports detected dependencies with the entry name as evidence', async () => {
    const client = lambdaClientResolvingLocation();
    const zipBuffer = buildZip({
      'index.js': `
        const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
        const s3 = new S3Client({});
        s3.send(new GetObjectCommand({ Bucket: 'my-uploads-bucket' }));
      `,
      'node_modules/some-dep/index.js': `console.log('vendor code, should still be scanned since it is a .js file');`,
      'README.md': `# Not code, should be skipped (unsupported extension)`,
    });
    const download = jest.fn().mockResolvedValue(zipBuffer);
    const resolver = new SourceCodeDependencyResolver(
      client,
      { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 },
      download,
    );

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([
      {
        targetType: 'S3',
        targetId: 'arn:aws:s3:::my-uploads-bucket',
        direction: 'OUTBOUND_CALL',
        confidence: 'MEDIUM',
        discoveryMethods: ['SOURCE_CODE'],
        metadata: { sourceFile: 'index.js', parameter: 'Bucket' },
      },
    ]);
  });

  it('de-duplicates the same dependency detected across multiple files', async () => {
    const client = lambdaClientResolvingLocation();
    const fileContent = `
      const s3 = new S3Client({});
      s3.send(new GetObjectCommand({ Bucket: 'shared-bucket' }));
    `;
    const zipBuffer = buildZip({ 'a.js': fileContent, 'b.js': fileContent });
    const download = jest.fn().mockResolvedValue(zipBuffer);
    const resolver = new SourceCodeDependencyResolver(
      client,
      { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 },
      download,
    );

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toHaveLength(1);
  });

  it('skips a file whose extension is not analyzable', async () => {
    const client = lambdaClientResolvingLocation();
    const zipBuffer = buildZip({
      'data.json': `{ "Bucket": "should-not-be-detected" }`,
    });
    const download = jest.fn().mockResolvedValue(zipBuffer);
    const resolver = new SourceCodeDependencyResolver(
      client,
      { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 5000 },
      download,
    );

    const records = await resolver.resolveDependencies(baseContext());

    expect(records).toEqual([]);
  });

  it('stops scanning once the analysis time budget is exhausted, returning partial results', async () => {
    const client = lambdaClientResolvingLocation();
    const zipBuffer = buildZip({
      'a.js': `const s3 = new S3Client({}); s3.send(new GetObjectCommand({ Bucket: 'bucket-a' }));`,
      'b.js': `const s3 = new S3Client({}); s3.send(new GetObjectCommand({ Bucket: 'bucket-b' }));`,
    });
    const download = jest.fn().mockResolvedValue(zipBuffer);

    let now = 1_000;
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => {
      const value = now;
      now += 100; // each Date.now() call advances the clock
      return value;
    });

    // deadline = first Date.now() call (in resolveDependencies -> analyzePackage) + 1ms,
    // so by the time the loop checks the second entry, the deadline has already passed.
    const resolver = new SourceCodeDependencyResolver(
      client,
      { maxPackageSizeBytes: 1_000_000, maxAnalysisDurationMs: 1 },
      download,
    );

    const records = await resolver.resolveDependencies(baseContext());

    expect(records.length).toBeLessThan(2);

    dateSpy.mockRestore();
  });
});
