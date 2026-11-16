export const repositoryScenarios = [
  "success",
  "empty",
  "loading",
  "error",
] as const;

export type RepositoryScenario = (typeof repositoryScenarios)[number];

export function parseRepositoryScenario(
  value: string | null | undefined,
): RepositoryScenario {
  return (
    repositoryScenarios.find((scenario) => scenario === value) ?? "success"
  );
}
