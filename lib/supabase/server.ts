import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { AuthError } from "@supabase/supabase-js"
import { isSuspendedUser } from "@/lib/suspension"

export async function createClient() {
  const cookieStore = await cookies()

  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Server component — cookies can be read but not set
          }
        },
      },
    }
  )

  // Una cuenta suspendida cuenta como "sin sesión" en todo el servidor
  // (páginas, server actions y rutas usan este getUser). Ver lib/suspension.ts.
  const getUser = client.auth.getUser.bind(client.auth)
  client.auth.getUser = async (jwt) => {
    const res = await getUser(jwt)
    if (!isSuspendedUser(res.data.user)) return res
    return { data: { user: null }, error: new AuthError("Cuenta suspendida", 403, "user_banned") }
  }
  return client
}
