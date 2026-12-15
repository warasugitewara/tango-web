import { z } from 'zod'
import { ACCOUNT_DELETE_CONFIRMATION } from './account-confirmation'

export const accountDeleteSchema = z
  .object({ confirm: z.literal(ACCOUNT_DELETE_CONFIRMATION) })
  .strict()

export type AccountDeleteInput = z.infer<typeof accountDeleteSchema>
