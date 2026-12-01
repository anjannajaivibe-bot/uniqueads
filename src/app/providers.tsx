"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

const PHONE_NUMBER = "+919666566532";
const WHATSAPP_URL = "https://wa.me/919666566532";

// The marketing CTA should never cover the private ERP, authentication or install UI.
const privateRoutes = ["/admin", "/auth", "/login", "/api", "/install"];

function FloatingContactActions() {
  const pathname = usePathname();
  if (!pathname || privateRoutes.some((route) => pathname === route || pathname.startsWith(`${route}/`))) {
    return null;
  }

  return (
    <>
      <style>{`
        /* Persistent marketing contact shortcuts; independent of page-specific CSS. */
        .ua-floating-contact {
          position: fixed;
          z-index: 120;
          right: clamp(16px, 2.5vw, 32px);
          bottom: calc(24px + env(safe-area-inset-bottom, 0px));
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 12px;
        }
        .ua-floating-contact a {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 11px;
          min-height: 52px;
          padding: 0 19px 0 16px;
          border: 2px solid #fff;
          border-radius: 999px;
          box-shadow: 0 6px 24px rgba(8, 26, 61, .22);
          color: #fff;
          font: 750 13px/1.2 Inter, system-ui, sans-serif;
          letter-spacing: .01em;
          text-decoration: none;
          white-space: nowrap;
          transition: transform .18s ease, box-shadow .18s ease;
        }
        .ua-floating-contact a:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 28px rgba(8, 26, 61, .28);
          color: #fff;
        }
        .ua-floating-contact a:focus-visible {
          outline: 3px solid #ffab7e;
          outline-offset: 3px;
        }
        .ua-floating-contact svg {
          width: 24px;
          height: 24px;
          flex: 0 0 24px;
        }
        .ua-floating-whatsapp { background: #0b7d54; }
        .ua-floating-call { background: #0c2f6b; }
        /* Retire the homepage's old mobile-only fixed bar to avoid duplicate CTAs. */
        .ua-mobile-cta { display: none !important; }
        @media (max-width: 700px) {
          .ua-floating-contact {
            right: 16px;
            bottom: calc(18px + env(safe-area-inset-bottom, 0px));
            gap: 10px;
          }
          .ua-floating-contact a {
            width: 54px;
            height: 54px;
            min-height: 54px;
            padding: 0;
          }
          .ua-floating-contact a span { display: none; }
        }
        @media (prefers-reduced-motion: reduce) {
          .ua-floating-contact a { transition: none; }
          .ua-floating-contact a:hover { transform: none; }
        }
      `}</style>
      <nav className="ua-floating-contact" aria-label="Contact Unique Ads">
        <a
          className="ua-floating-whatsapp"
          href={WHATSAPP_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat with Unique Ads on WhatsApp"
          title="Chat with Unique Ads on WhatsApp"
        >
          <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true" focusable="false">
            <path d="M16 .8C7.6.8.8 7.6.8 16c0 2.7.7 5.3 2 7.6L.6 31.4l8-2.1c2.2 1.2 4.8 1.8 7.4 1.8 8.4 0 15.2-6.8 15.2-15.2S24.4.8 16 .8zm0 27.5c-2.3 0-4.5-.6-6.4-1.8l-.5-.3-4.7 1.2 1.2-4.6-.3-.5C4.1 20.4 3.5 18.2 3.5 16c0-6.9 5.6-12.5 12.5-12.5S28.5 9.1 28.5 16 22.9 28.3 16 28.3zm6.9-9.3c-.4-.2-2.2-1.1-2.5-1.2-.3-.1-.6-.2-.8.2-.2.4-1 1.2-1.2 1.5-.2.2-.4.3-.8.1-.4-.2-1.6-.6-3.1-1.9-1.1-1-1.9-2.2-2.1-2.6-.2-.4 0-.6.2-.8l.6-.7.4-.6c.1-.2.1-.5 0-.7l-1.1-2.7c-.3-.7-.6-.6-.8-.6h-.7c-.3 0-.7.1-1 .5-.4.4-1.3 1.3-1.3 3.1s1.3 3.6 1.5 3.8c.2.2 2.6 4.1 6.3 5.7.9.4 1.6.6 2.1.8.9.3 1.7.3 2.3.2.7-.1 2.2-.9 2.5-1.7s.3-1.6.2-1.8c-.1-.2-.4-.3-.8-.5z" />
          </svg>
          <span>WhatsApp</span>
        </a>
        <a
          className="ua-floating-call"
          href={`tel:${PHONE_NUMBER}`}
          aria-label="Call Unique Ads at +91 96665 66532"
          title="Call Unique Ads at +91 96665 66532"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.34 1.9.66 2.8a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.28-1.23a2 2 0 0 1 2.11-.45c.9.32 1.84.54 2.8.66A2 2 0 0 1 22 16.92z" />
          </svg>
          <span>Call Now</span>
        </a>
      </nav>
    </>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return <>{children}<FloatingContactActions /></>;
}

export default Providers;
