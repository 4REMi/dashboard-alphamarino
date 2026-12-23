import { NextResponse, type NextRequest } from "next/server"
import { createServerClient } from "@supabase/ssr"
import { isSuspendedUser } from "@/lib/suspension"

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  const pathname = request.nextUrl.pathname

  // Public paths — always accessible
  if (
    pathname.startsWith("/login") ||
    pathname.startsWith("/share") ||
    pathname.startsWith("/legal") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/.well-known") ||
    pathname.startsWith("/api")
  ) {
    return supabaseResponse
  }

  // Not logged in — redirect to login
  if (!user) {
    const url = request.nextUrl.clone()
    url.pathname = "/login"
    // Consentimiento OAuth del MCP: al entrar, regresar a la misma
    // autorización (con todos sus parámetros) en vez de al inicio.
    if (pathname.startsWith("/oauth/")) {
      url.search = ""
      url.searchParams.set("next", `${pathname}${request.nextUrl.search}`)
    }
    return NextResponse.redirect(url)
  }

  // Cuenta suspendida con la sesión todavía abierta — ver lib/suspension.ts
  if (isSuspendedUser(user)) {
    const url = request.nextUrl.clone()
    url.pathname = "/login"
    url.search = "?error=suspended"
    return NextResponse.redirect(url, 303)
  }

  return supabaseResponse
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
