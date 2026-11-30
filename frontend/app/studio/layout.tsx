import { AuthGate } from "@/components/auth-gate";

/** Everything under /studio is private: in supabase mode it renders only once signed in. */
export default function StudioLayout({ children }: LayoutProps<"/studio">) {
  return <AuthGate>{children}</AuthGate>;
}
