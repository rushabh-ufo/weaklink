export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface ApplicationConfig {
  stage: string;
  tableName: string;
  allowedOrigin: string;
  logLevel: LogLevel;
  awsRegion: string;
  /** Safety cap for optional source-code dependency analysis — see docs/dependency-discovery.md. */
  maxSourceCodePackageSizeBytes: number;
  /** Wall-clock budget for scanning one function's deployment package, in milliseconds. */
  maxSourceCodeAnalysisDurationMs: number;
  /**
   * The one pinned Bedrock model ARN/ID the Narrative Generator is allowed
   * to call (DESIGN.md §8). Undefined means AI narrative generation is
   * unavailable and `AiRiskAnalysisService` always falls back to its
   * deterministic template — a valid, fully-functional configuration, not
   * an error (spec: the tool is fully explainable without Bedrock).
   */
  bedrockModelId?: string;
  /**
   * Name of the Lambda function `start-analysis` asynchronously invokes
   * (`InvocationType: 'Event'`) to actually run `AnalysisOrchestratorService`
   * once a job is persisted — see `handlers/run-analysis-worker.ts`.
   * Undefined means that trigger is skipped (e.g. a unit test, or a stage
   * that hasn't wired it) — the job stays `PENDING` rather than the handler
   * failing outright, since job creation itself still succeeded.
   */
  runAnalysisWorkerFunctionName?: string;
  /**
   * ARN of the IAM role assumed for every AWS API call that inspects the
   * account being analyzed (Lambda/IAM/CloudWatch/S3/SQS/SNS/EventBridge/API
   * Gateway/Step Functions/Kinesis discovery and metrics — never DynamoDB,
   * Bedrock, or this application's own Lambda-to-Lambda invoke, which stay
   * on the calling function's own execution-role credentials). See
   * `utils/target-environment-credentials.ts` and docs/infrastructure.md.
   * Undefined means "assume nothing" — those AWS SDK clients fall back to
   * the calling function's own execution-role credentials, e.g. local `sam
   * local`/unit tests, or a stage that hasn't wired the role.
   */
  targetEnvironmentRoleArn?: string;
}

const DEFAULT_MAX_SOURCE_CODE_PACKAGE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
const DEFAULT_MAX_SOURCE_CODE_ANALYSIS_DURATION_MS = 5_000; // 5 seconds

function readEnv(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value !== undefined && value !== '') {
    return value;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(`Missing required environment variable: ${name}`);
}

function readOptionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value !== undefined && value !== '' ? value : undefined;
}

function readEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): ApplicationConfig {
  return {
    stage: readEnv('STAGE', 'dev'),
    tableName: readEnv('TABLE_NAME', 'weaklink-analysis-local'),
    allowedOrigin: readEnv('ALLOWED_ORIGIN', '*'),
    logLevel: readEnv('LOG_LEVEL', 'INFO') as LogLevel,
    awsRegion: readEnv('AWS_REGION', 'us-east-1'),
    maxSourceCodePackageSizeBytes: readEnvInt(
      'MAX_SOURCE_CODE_PACKAGE_SIZE_BYTES',
      DEFAULT_MAX_SOURCE_CODE_PACKAGE_SIZE_BYTES,
    ),
    maxSourceCodeAnalysisDurationMs: readEnvInt(
      'MAX_SOURCE_CODE_ANALYSIS_DURATION_MS',
      DEFAULT_MAX_SOURCE_CODE_ANALYSIS_DURATION_MS,
    ),
    bedrockModelId: readOptionalEnv('BEDROCK_MODEL_ID'),
    runAnalysisWorkerFunctionName: readOptionalEnv('RUN_ANALYSIS_WORKER_FUNCTION_NAME'),
    targetEnvironmentRoleArn: readOptionalEnv('TARGET_ENVIRONMENT_ROLE_ARN'),
  };
}
