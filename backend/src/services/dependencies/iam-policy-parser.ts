export interface AllowStatement {
  sid?: string;
  actions: string[];
  resources: string[];
}

interface RawStatement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  Resource?: string | string[];
}

interface RawPolicyDocument {
  Statement?: RawStatement | RawStatement[];
}

function toArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

/**
 * Parses an IAM policy document as returned by `iam:GetRolePolicy` or
 * `iam:GetPolicyVersion`. Both APIs URL-encode the JSON document (per AWS's
 * documented behavior), so this decodes it before parsing. Returns only
 * `Effect: "Allow"` statements — a Deny grants nothing and is irrelevant to
 * "what might this function call".
 */
export function parseAllowStatements(rawDocument: string | undefined): AllowStatement[] {
  if (!rawDocument) {
    return [];
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawDocument);
  } catch {
    decoded = rawDocument;
  }

  let document: RawPolicyDocument;
  try {
    document = JSON.parse(decoded) as RawPolicyDocument;
  } catch {
    return [];
  }

  const statements: AllowStatement[] = [];
  for (const raw of toArray(document.Statement)) {
    if (raw.Effect !== 'Allow') {
      continue;
    }
    const resources = toArray(raw.Resource).filter((r): r is string => typeof r === 'string');
    if (resources.length === 0) {
      continue;
    }
    const actions = toArray(raw.Action).filter((a): a is string => typeof a === 'string');
    statements.push({ sid: raw.Sid, actions, resources });
  }
  return statements;
}
