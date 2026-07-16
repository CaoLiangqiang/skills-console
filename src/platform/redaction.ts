export function redactSensitiveText(value: string): string {
  return value
    .replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1***@')
    .replace(/([?&](?:token|access_token|auth|key)=)[^&\s]+/gi, '$1***')
    .replace(/(ghp_|github_pat_|glpat-)[a-zA-Z0-9_-]+/g, '$1***');
}
