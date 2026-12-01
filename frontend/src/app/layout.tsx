import type { Metadata, Viewport } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import "./globals.css";
import { PwaRuntimeManager } from './PwaRuntimeManager';
import { BackNavigationProvider } from '@/features/navigation';

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FBFBF9" },
    { media: "(prefers-color-scheme: dark)", color: "#0C0A09" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || "https://arth-9h3f.vercel.app"),
  title: "SpendSense — Personal Finance",
  description:
    "A clear, private-first personal finance workspace for tracking Indian income and spending, reviewing transactions, and organizing financial documents.",
  applicationName: "SpendSense",
  openGraph: {
    title: "SpendSense — Personal Finance",
    description: "Track income and spending, review transaction suggestions, and organize financial documents.",
    siteName: "SpendSense",
    type: "website",
    images: [{ url: "/brand/spendsense-og.png", width: 1200, height: 630, alt: "SpendSense personal finance" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "SpendSense",
  },
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48", type: "image/x-icon" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Establish dark theme and capture early PWA install prompt before hydration */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var saved = localStorage.getItem('theme');
                  var root = document.documentElement;
                  var resolvedTheme = saved === 'light' ? 'light' : 'dark';
                  if (resolvedTheme === 'light') {
                    root.classList.remove('dark');
                    root.classList.add('light');
                  } else {
                    root.classList.remove('light');
                    root.classList.add('dark');
                  }
                  root.setAttribute('data-theme', resolvedTheme);
                  root.style.colorScheme = resolvedTheme;
                  var themeColor = resolvedTheme === 'light' ? '#FBFBF9' : '#0C0A09';
                  var metaTags = document.querySelectorAll('meta[name="theme-color"]');
                  metaTags.forEach(function(tag) {
                    tag.removeAttribute('media');
                    tag.setAttribute('content', themeColor);
                  });
                } catch (e) {
                  document.documentElement.classList.add('dark');
                  document.documentElement.setAttribute('data-theme', 'dark');
                  document.documentElement.style.colorScheme = 'dark';
                }
                try {
                  window.addEventListener('beforeinstallprompt', function(e) {
                    e.preventDefault();
                    window.__arthDeferredInstallPrompt = e;
                    window.dispatchEvent(new Event('arth:pwa-installable'));
                  });
                  window.addEventListener('appinstalled', function() {
                    window.__arthDeferredInstallPrompt = null;
                    window.__arthPwaInstalled = true;
                    window.dispatchEvent(new Event('arth:pwa-installed'));
                  });
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <PwaRuntimeManager />
        <BackNavigationProvider>
          {children}
        </BackNavigationProvider>
      </body>
    </html>
  );
}
