export interface AgentSummaryProps {
  summary: string;
}

export function AgentSummary({ summary }: AgentSummaryProps) {
  return <div className="summary">{summary}</div>;
}
