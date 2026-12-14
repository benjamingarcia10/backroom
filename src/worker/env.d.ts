interface OptionalVars {
  /**
   * Replaces every Google host, so the fake Google server can stand in for
   * local development and tests. A deployment leaves it unset.
   */
  GOOGLE_API_BASE?: string
}

interface Env extends OptionalVars {}

declare namespace Cloudflare {
  interface Env extends OptionalVars {}
}
