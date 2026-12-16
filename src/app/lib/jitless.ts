import { z } from 'zod'

// The page's policy forbids eval. Without this, zod probes for it with `Function('')` as the first schema is built, and the browser logs the blocked probe as a policy violation.
z.config({ jitless: true })
