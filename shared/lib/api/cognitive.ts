import { api } from "../api";

// 注意：旧 Strike→Bond→Cluster 模型已在 migration 064 废弃（DROP TABLE）。
// ClusterSummary/ClusterMember/ClusterDetail 类型与 fetchClusters/fetchClusterDetail
// 已删除（fix-cluster-frontend-removal）。请改用 shared/lib/api/topics.ts 的 fetchTopics。

export interface RelatedRecord {
  record_id: string;
  title: string;
  short_summary: string;
  relevance: number;
  created_at: string;
}

export interface RelatedResponse {
  related: RelatedRecord[];
  count: number;
}

export async function fetchRelatedRecords(
  recordId: string,
): Promise<RelatedResponse> {
  return api.get(`/api/v1/records/${recordId}/related`);
}

export interface CognitiveStats {
  polarity_distribution: Record<string, number>;
  realize_lag_days: number;
  contradiction_count: number;
  total_strikes: number;
  total_bonds: number;
}

export async function fetchCognitiveStats(): Promise<CognitiveStats> {
  return api.get("/api/v1/cognitive/stats");
}
