import { ResourcePolicyGrant } from './trigger-resolver';

interface RawPolicyStatement {
  Sid?: string;
  Effect?: string;
  Principal?: { Service?: string | string[] } | string;
  Action?: string | string[];
  Condition?: Record<string, Record<string, string | string[]>>;
}

interface RawPolicyDocument {
  Statement?: RawPolicyStatement[];
}

function findConditionValue(
  condition: RawPolicyStatement['Condition'],
  targetKey: string,
): string | undefined {
  if (!condition) {
    return undefined;
  }
  for (const operatorBlock of Object.values(condition)) {
    for (const [key, value] of Object.entries(operatorBlock)) {
      if (key.toLowerCase() === targetKey.toLowerCase()) {
        return Array.isArray(value) ? value[0] : value;
      }
    }
  }
  return undefined;
}

/**
 * Parses the raw JSON string returned by `lambda:GetPolicy` into the
 * `lambda:InvokeFunction` grants it contains — one per (service principal,
 * source ARN) pair. Used to discover S3/SNS/EventBridge/API Gateway triggers,
 * which AWS represents as a resource-based permission on the function rather
 * than an event source mapping.
 */
export function parseResourcePolicyGrants(policyJson: string | undefined): ResourcePolicyGrant[] {
  if (!policyJson) {
    return [];
  }

  let document: RawPolicyDocument;
  try {
    document = JSON.parse(policyJson) as RawPolicyDocument;
  } catch {
    return [];
  }

  const grants: ResourcePolicyGrant[] = [];
  for (const statement of document.Statement ?? []) {
    if (statement.Effect !== 'Allow') {
      continue;
    }
    const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
    if (!actions.includes('lambda:InvokeFunction')) {
      continue;
    }

    const principal = statement.Principal;
    const services =
      typeof principal === 'object' && principal !== null && principal.Service
        ? Array.isArray(principal.Service)
          ? principal.Service
          : [principal.Service]
        : [];

    for (const principalService of services) {
      grants.push({
        sid: statement.Sid,
        principalService,
        sourceArn: findConditionValue(statement.Condition, 'AWS:SourceArn'),
        sourceAccount: findConditionValue(statement.Condition, 'AWS:SourceAccount'),
        action: 'lambda:InvokeFunction',
      });
    }
  }
  return grants;
}
