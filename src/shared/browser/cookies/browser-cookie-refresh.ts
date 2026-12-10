/** A jar whose cookies Orca can refresh from the browser profile they were imported from. */
export type BrowserCookieRefreshSource = {
  browserFamily: string
  profileDirectory: string
  profileName: string
  siteCount: number
  /** True when the last import from this source covered every site rather than chosen sites. */
  allSites: boolean
  /** Last import or refresh of any of its sites. */
  lastImportAt: number
  /** Set once at least one refresh has run for this source. */
  lastRefreshedAt: number | null
}

/** Which jar a refresh reads or fills; mirrors the import's routes. */
export type BrowserCookieRefreshTarget = {
  profileId: string
  /** An SSH host's jar for the profile, on this desktop. */
  sshTargetId?: string
  /** A paired server's route jar on this desktop. */
  environmentId?: string
  /** With environmentId: that page's own jar. */
  browserPageId?: string
  /** The server's metadata for profileId, as the client-host import takes it. */
  profile?: unknown
}
