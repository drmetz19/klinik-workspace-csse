import { defineCloudflareConfig } from '@opennextjs/cloudflare'
import memoryQueue from '@opennextjs/cloudflare/overrides/queue/memory-queue'

// Every page reads the session cookie, so nothing is statically cached; no incremental cache bucket needed.
// The memory queue still lets any stale entry revalidate in the same Worker.
export default defineCloudflareConfig({
  queue: memoryQueue,
})
