import { DependencyTargetType } from './dependency.model';

export type DependencyHealthMetricStatus = 'OK' | 'UNAVAILABLE';

export interface DependencyHealthMetric {
  /** CloudWatch metric name, e.g. "ApproximateNumberOfMessagesVisible". */
  name: string;
  /** The statistic requested, e.g. "Sum", "Maximum", "Average". */
  stat: string;
  /** Null whenever status is 'UNAVAILABLE'. */
  value: number | null;
  status: DependencyHealthMetricStatus;
  /** Populated whenever status is 'UNAVAILABLE' — why we couldn't get a value. */
  reason?: string;
}

export interface DependencyHealthSnapshot {
  targetType: DependencyTargetType;
  /** Matches the DependencyRecord.targetId this snapshot enriches. */
  targetId: string;
  namespace: string;
  windowStart: string;
  windowEnd: string;
  metrics: DependencyHealthMetric[];
}
