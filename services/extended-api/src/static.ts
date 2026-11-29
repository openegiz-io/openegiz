export const ditto_username = process.env.DITTO_USERNAME_API
export const ditto_password = process.env.DITTO_PASSWORD_API
export const default_policy_ids = (process.env.DEFAULT_POLICY_IDS ?? 'default:basic_policy')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
