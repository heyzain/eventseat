export type DependencyStatus = 'ok' | 'unavailable';

export interface Readiness {
  status: 'ready' | 'unavailable';
  database: DependencyStatus;
  redis: DependencyStatus;
}
