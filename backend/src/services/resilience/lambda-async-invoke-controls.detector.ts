import { LambdaClient, GetFunctionEventInvokeConfigCommand } from '@aws-sdk/client-lambda';
import {
  ResilienceControlDetector,
  ResilienceControlFinding,
  ResilienceDetectionContext,
  appliesToAsyncFailureHandling,
} from './resilience-control-detector';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

/** AWS's platform default when no explicit async invoke config has ever been set — not a gap, just unconfigured. */
const PLATFORM_DEFAULT_MAX_RETRY_ATTEMPTS = 2;

/**
 * Detects destination and retry controls from `lambda:GetFunctionEventInvokeConfig`.
 * Only applicable to asynchronous-style invocations (see
 * `appliesToAsyncFailureHandling`) — skipped entirely otherwise.
 */
export class LambdaAsyncInvokeControlsDetector implements ResilienceControlDetector {
  constructor(private readonly client: LambdaClient = new LambdaClient({ credentials: targetEnvironmentCredentials() })) {}

  async detect(context: ResilienceDetectionContext): Promise<ResilienceControlFinding[]> {
    if (!appliesToAsyncFailureHandling(context.dependencies)) {
      return [];
    }

    const { functionConfig } = context;
    const functionArn = functionConfig.functionArn;

    let onFailureDestination: string | undefined;
    let onSuccessDestination: string | undefined;
    let maximumRetryAttempts: number | undefined;
    let hasExplicitConfig = true;

    try {
      const response = await this.client.send(
        new GetFunctionEventInvokeConfigCommand({ FunctionName: functionArn }),
      );
      onFailureDestination = response.DestinationConfig?.OnFailure?.Destination;
      onSuccessDestination = response.DestinationConfig?.OnSuccess?.Destination;
      maximumRetryAttempts = response.MaximumRetryAttempts;
    } catch (error) {
      if ((error as { name?: string })?.name === 'ResourceNotFoundException') {
        hasExplicitConfig = false; // no explicit config was ever set — platform defaults apply
      } else {
        logger.warn('Could not fetch async invoke config for function', {
          functionArn,
          error: error instanceof Error ? error.message : String(error),
        });
        return []; // genuinely unknown (permissions, throttling) — report nothing rather than guess
      }
    }

    const effectiveMaxRetryAttempts = hasExplicitConfig
      ? (maximumRetryAttempts ?? PLATFORM_DEFAULT_MAX_RETRY_ATTEMPTS)
      : PLATFORM_DEFAULT_MAX_RETRY_ATTEMPTS;

    return [
      {
        category: 'LAMBDA_DESTINATION_ON_FAILURE',
        label: 'Asynchronous invocation on-failure destination',
        scope: functionArn,
        implemented: onFailureDestination !== undefined,
        evidence: onFailureDestination ? { destination: onFailureDestination } : undefined,
      },
      {
        category: 'LAMBDA_DESTINATION_ON_SUCCESS',
        label: 'Asynchronous invocation on-success destination',
        scope: functionArn,
        implemented: onSuccessDestination !== undefined,
        evidence: onSuccessDestination ? { destination: onSuccessDestination } : undefined,
      },
      {
        category: 'LAMBDA_ASYNC_RETRY_CONFIG',
        label: 'Asynchronous invocation retry configuration',
        scope: functionArn,
        implemented: effectiveMaxRetryAttempts > 0,
        evidence: {
          maximumRetryAttempts: hasExplicitConfig
            ? effectiveMaxRetryAttempts
            : `default (${PLATFORM_DEFAULT_MAX_RETRY_ATTEMPTS})`,
        },
      },
    ];
  }
}
