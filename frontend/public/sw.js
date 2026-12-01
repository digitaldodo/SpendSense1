/**
 * SpendSense service worker. Supports installed mobile and desktop PWAs for
 * static shell caching and offline bootstrap, while keeping APIs, auth, and
 * personalized SSR HTML strictly network-only.
 */
const SW_VERSION = 'v1-tpd6x1';
const CACHE_NAME = 'arth-shell-v2-' + SW_VERSION;
const PRECACHE_ASSETS = ["/offline","/manifest.webmanifest","/favicon.ico","/favicon.svg","/icons/icon-192x192.png","/icons/icon-512x512.png","/icons/icon-512x512-maskable.png","/icons/apple-touch-icon.png","/_next/static/chunks/00_dr78tgv1n0.js","/_next/static/chunks/01zd_ah8kwzdz.js","/_next/static/chunks/02c8b9n5zs0b1.js","/_next/static/chunks/040-hxnl7nf7t.js","/_next/static/chunks/05u43fqku3071.js","/_next/static/chunks/09r3l8t24d2nj.js","/_next/static/chunks/0cz1d0mv5g_q7.js","/_next/static/chunks/0fys1xs1fpeso.js","/_next/static/chunks/0koe8oddmzyau.js","/_next/static/chunks/0lduga4fa7m7j.js","/_next/static/chunks/0mwc4nzca9bl9.js","/_next/static/chunks/0nwa3gy97r5lz.js","/_next/static/chunks/0oa1_fy5n17xc.js","/_next/static/chunks/0ogi-ywkv-wcp.js","/_next/static/chunks/0r-py5a7_jgtj.js","/_next/static/chunks/0ygl7m8-76u62.js","/_next/static/chunks/108p-oacvi3sa.js","/_next/static/chunks/12-mtc2mqy74d.js","/_next/static/chunks/13mnxhpyhlx3i.js","/_next/static/chunks/18uzv8w8wme1x.js","/_next/static/chunks/1is8fir0x7_rh.js","/_next/static/chunks/1ko8b1a7hh4uh.js","/_next/static/chunks/1l9eb6eapfpax.js","/_next/static/chunks/1n4jf4fc83_44.js","/_next/static/chunks/1t7mpjoy_mlpi.css","/_next/static/chunks/1ucw2ffhiohxe.js","/_next/static/chunks/1_8soqubagpio.js","/_next/static/chunks/20bk2bvuqcdi3.js","/_next/static/chunks/24jq2go0akwf1.js","/_next/static/chunks/28dfj38h8669r.js","/_next/static/chunks/28ynrhqgm22c0.js","/_next/static/chunks/2anbt-3k4457t.js","/_next/static/chunks/2btf94mapvh_3.js","/_next/static/chunks/2bzb6i_r5v-45.js","/_next/static/chunks/2j19s50ozml3o.js","/_next/static/chunks/2j953rv3bxyq_.js","/_next/static/chunks/2oj0lirp7cl86.js","/_next/static/chunks/33iyow9c1gsv4.css","/_next/static/chunks/361wqh1_nemnh.js","/_next/static/chunks/37y9m50abarst.js","/_next/static/chunks/3cl19zwtk5g-8.js","/_next/static/chunks/3dfstnj8sorc4.js","/_next/static/chunks/3dnvhdzh0i0mf.js","/_next/static/chunks/3e0v7myj-dcb3.js","/_next/static/chunks/3ik6eb4581tqy.js","/_next/static/chunks/3j_l3yoq0-336.js","/_next/static/chunks/3p-s7mg-gtlji.js","/_next/static/chunks/3s2r2w6zjuvkj.js","/_next/static/chunks/3sdi7u2qwyyom.js","/_next/static/chunks/3u7c5d70618mf.js","/_next/static/chunks/3vf_ug4c9h-on.js","/_next/static/chunks/3vxkrhxwjabmz.js","/_next/static/chunks/3xxmu0ujk59j1.js","/_next/static/chunks/435slstx-5bbx.js","/_next/static/chunks/turbopack-2u1d16houkiyo.js","/_next/static/media/07a39a8a4660cc7c-s.p.0r6juujl39pe6.woff2","/_next/static/media/07c7676b89ed2778-s.p.2bn3s6zvc0dyp.woff2","/_next/static/media/2a04751c893bf294-s.1rgnod-3esatf.woff2","/_next/static/media/2bb852295097cd96-s.2dbetqa9o8jxf.woff2","/_next/static/media/2fb76073e23fd9e4-s.3lvt2whj97whp.woff2","/_next/static/media/45462fd7b7c12654-s.0k62hbripvv8p.woff2","/_next/static/media/46a9e2f250689b4a-s.0-dom-5bn10r2.woff2","/_next/static/media/6131cbbf5549afa2-s.2uwcyprjm3xu3.woff2","/_next/static/media/6e342921ee4dcd9d-s.2tuy5pz7dlieh.woff2","/_next/static/media/76b70a1dbe058eb5-s.1y4-pdgsjb-pw.woff2","/_next/static/media/9eb5a876700c0028-s.1uyisp29ctx0d.woff2","/_next/static/media/b0c6b664fd57c2c6-s.31988l_ccedte.woff2","/_next/static/media/ba63f6a0e436df8e-s.3-6t-g6q0vh0a.woff2","/_next/static/v5-s4Q7a6XtxtrETUJlIO/_buildManifest.js","/_next/static/v5-s4Q7a6XtxtrETUJlIO/_clientMiddlewareManifest.js","/_next/static/v5-s4Q7a6XtxtrETUJlIO/_ssgManifest.js","/offline.html"];
const FALLBACK_OFFLINE_HTML = "<!DOCTYPE html><html lang=\"en\" class=\"MOT0tq_variable FlyLvG_variable h-full antialiased\"><head><meta charSet=\"utf-8\"/><meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\"/><link rel=\"preload\" href=\"/_next/static/media/07a39a8a4660cc7c-s.p.0r6juujl39pe6.woff2\" as=\"font\" crossorigin=\"\" type=\"font/woff2\"/><link rel=\"preload\" href=\"/_next/static/media/07c7676b89ed2778-s.p.2bn3s6zvc0dyp.woff2\" as=\"font\" crossorigin=\"\" type=\"font/woff2\"/><link rel=\"stylesheet\" href=\"/_next/static/chunks/33iyow9c1gsv4.css\" data-precedence=\"next\"/><link rel=\"preload\" as=\"script\" fetchPriority=\"low\" href=\"/_next/static/chunks/0ygl7m8-76u62.js\"/><script src=\"/_next/static/chunks/3dfstnj8sorc4.js\" async=\"\"></script><script src=\"/_next/static/chunks/0ogi-ywkv-wcp.js\" async=\"\"></script><script src=\"/_next/static/chunks/3ik6eb4581tqy.js\" async=\"\"></script><script src=\"/_next/static/chunks/3u7c5d70618mf.js\" async=\"\"></script><script src=\"/_next/static/chunks/turbopack-2u1d16houkiyo.js\" async=\"\"></script><script src=\"/_next/static/chunks/37y9m50abarst.js\" async=\"\"></script><script src=\"/_next/static/chunks/28ynrhqgm22c0.js\" async=\"\"></script><script src=\"/_next/static/chunks/108p-oacvi3sa.js\" async=\"\"></script><script src=\"/_next/static/chunks/1ko8b1a7hh4uh.js\" async=\"\"></script><script src=\"/_next/static/chunks/2bzb6i_r5v-45.js\" async=\"\"></script><script src=\"/_next/static/chunks/3xxmu0ujk59j1.js\" async=\"\"></script><script src=\"/_next/static/chunks/1_8soqubagpio.js\" async=\"\"></script><meta name=\"theme-color\" content=\"#FBFBF9\" media=\"(prefers-color-scheme: light)\"/><meta name=\"theme-color\" content=\"#0C0A09\" media=\"(prefers-color-scheme: dark)\"/><title>SpendSense — Personal Finance</title><meta name=\"description\" content=\"A clear, private-first personal finance workspace for tracking Indian income and spending, reviewing transactions, and organizing financial documents.\"/><meta name=\"application-name\" content=\"SpendSense\"/><link rel=\"manifest\" href=\"/manifest.webmanifest\"/><meta name=\"mobile-web-app-capable\" content=\"yes\"/><meta name=\"apple-mobile-web-app-title\" content=\"SpendSense\"/><meta name=\"apple-mobile-web-app-status-bar-style\" content=\"default\"/><meta property=\"og:title\" content=\"SpendSense — Personal Finance\"/><meta property=\"og:description\" content=\"Track income and spending, review transaction suggestions, and organize financial documents.\"/><meta property=\"og:site_name\" content=\"SpendSense\"/><meta property=\"og:image\" content=\"https://arth-9h3f.vercel.app/brand/spendsense-og.png\"/><meta property=\"og:image:width\" content=\"1200\"/><meta property=\"og:image:height\" content=\"630\"/><meta property=\"og:image:alt\" content=\"SpendSense personal finance\"/><meta property=\"og:type\" content=\"website\"/><meta name=\"twitter:card\" content=\"summary_large_image\"/><meta name=\"twitter:title\" content=\"SpendSense — Personal Finance\"/><meta name=\"twitter:description\" content=\"Track income and spending, review transaction suggestions, and organize financial documents.\"/><meta name=\"twitter:image\" content=\"https://arth-9h3f.vercel.app/brand/spendsense-og.png\"/><meta name=\"twitter:image:alt\" content=\"SpendSense personal finance\"/><meta name=\"twitter:image:width\" content=\"1200\"/><meta name=\"twitter:image:height\" content=\"630\"/><link rel=\"icon\" href=\"/favicon.ico?favicon.2fgjjepvqf8y4.ico\" sizes=\"48x48\" type=\"image/x-icon\"/><link rel=\"icon\" href=\"/favicon.svg\" type=\"image/svg+xml\"/><link rel=\"icon\" href=\"/favicon.ico\" sizes=\"16x16 32x32 48x48\" type=\"image/x-icon\"/><link rel=\"icon\" href=\"/icons/icon-192x192.png\" sizes=\"192x192\" type=\"image/png\"/><link rel=\"icon\" href=\"/icons/icon-512x512.png\" sizes=\"512x512\" type=\"image/png\"/><link rel=\"apple-touch-icon\" href=\"/icons/apple-touch-icon.png\" sizes=\"180x180\" type=\"image/png\"/><meta name=\"next-size-adjust\" content=\"\"/><script>\n              (function() {\n                try {\n                  var saved = localStorage.getItem('theme');\n                  var root = document.documentElement;\n                  var resolvedTheme = saved === 'light' ? 'light' : 'dark';\n                  if (resolvedTheme === 'light') {\n                    root.classList.remove('dark');\n                    root.classList.add('light');\n                  } else {\n                    root.classList.remove('light');\n                    root.classList.add('dark');\n                  }\n                  root.setAttribute('data-theme', resolvedTheme);\n                  root.style.colorScheme = resolvedTheme;\n                  var themeColor = resolvedTheme === 'light' ? '#FBFBF9' : '#0C0A09';\n                  var metaTags = document.querySelectorAll('meta[name=\"theme-color\"]');\n                  metaTags.forEach(function(tag) {\n                    tag.removeAttribute('media');\n                    tag.setAttribute('content', themeColor);\n                  });\n                } catch (e) {\n                  document.documentElement.classList.add('dark');\n                  document.documentElement.setAttribute('data-theme', 'dark');\n                  document.documentElement.style.colorScheme = 'dark';\n                }\n                try {\n                  window.addEventListener('beforeinstallprompt', function(e) {\n                    e.preventDefault();\n                    window.__arthDeferredInstallPrompt = e;\n                    window.dispatchEvent(new Event('arth:pwa-installable'));\n                  });\n                  window.addEventListener('appinstalled', function() {\n                    window.__arthDeferredInstallPrompt = null;\n                    window.__arthPwaInstalled = true;\n                    window.dispatchEvent(new Event('arth:pwa-installed'));\n                  });\n                } catch (e) {}\n              })();\n            </script><script src=\"/_next/static/chunks/0cz1d0mv5g_q7.js\" noModule=\"\"></script></head><body class=\"min-h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]\"><div hidden=\"\"><!--$--><!--/$--></div><!--$--><main class=\"min-h-screen grid place-items-center px-6 py-12 bg-[var(--bg-canvas)] text-[var(--text-primary)]\"><section class=\"w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-center shadow-sm\"><h1 class=\"text-xl font-semibold\">Opening SpendSense</h1><p class=\"mt-3 text-sm leading-6 text-[var(--text-secondary)]\">Checking this device for your saved SpendSense session…</p></section></main><!--$--><!--/$--><!--/$--><script id=\"_R_\">(globalThis[\"TURBOPACK\"] || (globalThis[\"TURBOPACK\"] = [])).push({\"otherChunks\":[\"static/chunks/0ygl7m8-76u62.js\",\"static/chunks/3dfstnj8sorc4.js\",\"static/chunks/0ogi-ywkv-wcp.js\",\"static/chunks/3ik6eb4581tqy.js\",\"static/chunks/3u7c5d70618mf.js\"],\"runtimeModuleIds\":[67964]});</script><script src=\"/_next/static/chunks/0ygl7m8-76u62.js\" async=\"\"></script><script>(self.__next_f=self.__next_f||[]).push([0])</script><script>self.__next_f.push([1,\"1:\\\"/_next/static/chunks/37y9m50abarst.js\\\"\\n2:\\\"LoadingBoundaryProvider\\\"\\n3:I[77763,[\\\"$1\\\"],\\\"$2\\\"]\\n4:\\\"/_next/static/chunks/28ynrhqgm22c0.js\\\"\\n5:\\\"DashboardSkeleton\\\"\\n6:I[12222,[\\\"$1\\\",\\\"$4\\\"],\\\"$5\\\"]\\n11:I[60223,[\\\"$1\\\"],\\\"default\\\",1]\\n:HL[\\\"/_next/static/chunks/33iyow9c1gsv4.css\\\",\\\"style\\\"]\\n:HL[\\\"/_next/static/media/07a39a8a4660cc7c-s.p.0r6juujl39pe6.woff2\\\",\\\"font\\\",{\\\"crossOrigin\\\":\\\"\\\",\\\"type\\\":\\\"font/woff2\\\"}]\\n:HL[\\\"/_next/static/media/07c7676b89ed2778-s.p.2bn3s6zvc0dyp.woff2\\\",\\\"font\\\",{\\\"crossOrigin\\\":\\\"\\\",\\\"type\\\":\\\"font/woff2\\\"}]\\nd:X\\ne:[[\\\"children\\\",{\\\"s\\\":\\\"__PAGE__\\\",\\\"h\\\":512,\\\"d\\\":{\\\"r\\\":\\\"$Lf\\\",\\\"p\\\":false,\\\"v\\\":null}}]]\\nb:[[\\\"children\\\",{\\\"s\\\":\\\"offline\\\",\\\"h\\\":512,\\\"d\\\":{\\\"r\\\":\\\"$Lc\\\",\\\"p\\\":false,\\\"v\\\":\\\"$d\\\"},\\\"c\\\":\\\"$Qe\\\"}]]\\n0:{\\\"P\\\":null,\\\"c\\\":[\\\"\\\",\\\"offline\\\"],\\\"q\\\":\\\"\\\",\\\"i\\\":false,\\\"t\\\":{\\\"t\\\":{\\\"s\\\":\\\"\\\",\\\"h\\\":532,\\\"d\\\":{\\\"r\\\":[\\\"$\\\",\\\"$L3\\\",null,{\\\"loading\\\":[[\\\"$\\\",\\\"div\\\",\\\"l\\\",{\\\"role\\\":\\\"status\\\",\\\"aria-label\\\":\\\"Loading SpendSense\\\",\\\"className\\\":\\\"min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] pb-[max(6rem,calc(5rem+env(safe-area-inset-bottom)))] lg:pb-12 transition-colors select-none\\\",\\\"children\\\":[[\\\"$\\\",\\\"header\\\",null,{\\\"className\\\":\\\"sticky top-0 z-30 glass-nav border-b border-[var(--border-hairline)]\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"max-w-7xl 2xl:max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 xl:px-12 py-2.5 sm:py-3 flex items-center justify-between gap-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"flex items-center gap-2 sm:gap-2.5 shrink-0\\\",\\\"children\\\":[[\\\"$\\\",\\\"svg\\\",null,{\\\"xmlns\\\":\\\"http://www.w3.org/2000/svg\\\",\\\"viewBox\\\":\\\"0 0 620 160\\\",\\\"fill\\\":\\\"currentColor\\\",\\\"role\\\":\\\"img\\\",\\\"aria-label\\\":\\\"SpendSense\\\",\\\"className\\\":\\\"inline-block shrink-0 transition-colors h-6 sm:h-7 w-auto text-[var(--text-primary)] opacity-90\\\",\\\"children\\\":[[\\\"$\\\",\\\"title\\\",null,{\\\"children\\\":\\\"SpendSense\\\"}],[\\\"$\\\",\\\"g\\\",null,{\\\"children\\\":[[\\\"$\\\",\\\"rect\\\",null,{\\\"x\\\":\\\"0\\\",\\\"y\\\":\\\"0\\\",\\\"width\\\":\\\"160\\\",\\\"height\\\":\\\"160\\\",\\\"rx\\\":\\\"34\\\",\\\"fill\\\":\\\"#193F37\\\"}],[\\\"$\\\",\\\"path\\\",null,{\\\"d\\\":\\\"M 42 20 H 94 L 128 54 V 132 Q 128 140 120 140 H 40 Q 32 140 32 132 V 28 Q 32 20 42 20 Z\\\",\\\"fill\\\":\\\"#F6F4ED\\\"}],[\\\"$\\\",\\\"path\\\",null,{\\\"d\\\":\\\"M 94 20 V 54 H 128\\\",\\\"fill\\\":\\\"none\\\",\\\"stroke\\\":\\\"#D9E2D9\\\",\\\"strokeWidth\\\":\\\"3\\\",\\\"strokeLinejoin\\\":\\\"round\\\"}],[\\\"$\\\",\\\"path\\\",null,{\\\"d\\\":\\\"M 96 57 H 64 C 53 57 47 63 47 72 C 47 80 53 84 64 88 L 83 94 C 94 98 100 104 100 112 C 100 121 93 127 81 127 H 49\\\",\\\"fill\\\":\\\"none\\\",\\\"stroke\\\":\\\"#193F37\\\",\\\"strokeWidth\\\":\\\"10\\\",\\\"strokeLinecap\\\":\\\"round\\\",\\\"strokeLinejoin\\\":\\\"round\\\"}],[\\\"$\\\",\\\"path\\\",null,{\\\"d\\\":\\\"M 94 128 H 111\\\",\\\"stroke\\\":\\\"#B67645\\\",\\\"strokeWidth\\\":\\\"5\\\",\\\"strokeLinecap\\\":\\\"round\\\"}]]}],[\\\"$\\\",\\\"text\\\",null,{\\\"x\\\":\\\"184\\\",\\\"y\\\":\\\"106\\\",\\\"fill\\\":\\\"currentColor\\\",\\\"fontFamily\\\":\\\"Inter, Arial, sans-serif\\\",\\\"fontSize\\\":\\\"63\\\",\\\"fontWeight\\\":\\\"600\\\",\\\"letterSpacing\\\":\\\"-1.8\\\",\\\"children\\\":\\\"SpendSense\\\"}]]}],[\\\"$\\\",\\\"span\\\",null,{\\\"className\\\":\\\"hidden min-[350px]:inline-flex text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold px-1.5 sm:px-2 py-0.5 rounded-xs bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border border-[var(--border-subtle)] shrink-0\\\",\\\"children\\\":\\\"Ledger\\\"}]]}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"h-[34px] w-20 rounded-full bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)]\\\"}]]}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"lg:hidden border-t border-[var(--border-hairline)]/70 px-4 sm:px-6 py-1.5\\\",\\\"children\\\":[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"flex items-center gap-2\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"h-7 w-16 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"h-7 w-24 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"h-7 w-20 rounded-md bg-[var(--bg-surface-subtle)]\\\"}]]}]}]]}],[\\\"$\\\",\\\"main\\\",null,{\\\"className\\\":\\\"max-w-7xl 2xl:max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 xl:px-12 pt-5 sm:pt-7\\\",\\\"children\\\":[\\\"$\\\",\\\"$L6\\\",null,{}]}],[\\\"$\\\",\\\"nav\\\",null,{\\\"aria-hidden\\\":\\\"true\\\",\\\"className\\\":\\\"lg:hidden fixed bottom-0 left-0 right-0 z-30 glass-bottom-nav border-t border-[var(--border-hairline)] px-3 pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] flex justify-around items-center\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",\\\"0\\\",{\\\"className\\\":\\\"flex flex-col items-center gap-1 py-1 px-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-5 h-5 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-8 h-2 rounded-xs bg-[var(--bg-surface-subtle)]\\\"}]]}],[\\\"$\\\",\\\"div\\\",\\\"1\\\",{\\\"className\\\":\\\"flex flex-col items-center gap-1 py-1 px-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-5 h-5 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-8 h-2 rounded-xs bg-[var(--bg-surface-subtle)]\\\"}]]}],[\\\"$\\\",\\\"div\\\",\\\"2\\\",{\\\"className\\\":\\\"flex flex-col items-center gap-1 py-1 px-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-5 h-5 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-8 h-2 rounded-xs bg-[var(--bg-surface-subtle)]\\\"}]]}],[\\\"$\\\",\\\"div\\\",\\\"3\\\",{\\\"className\\\":\\\"flex flex-col items-center gap-1 py-1 px-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-5 h-5 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],\\\"$L7\\\"]}],\\\"$L8\\\"]}]]}],[],[\\\"$L9\\\"]],\\\"children\\\":\\\"$La\\\"}],\\\"p\\\":false,\\\"v\\\":null},\\\"c\\\":\\\"$Qb\\\"},\\\"h\\\":{\\\"r\\\":\\\"$L10\\\",\\\"p\\\":false,\\\"v\\\":null}},\\\"m\\\":\\\"$undefined\\\",\\\"G\\\":[\\\"$11\\\",[\\\"$L12\\\"]],\\\"S\\\":true,\\\"r\\\":\\\"$undefined\\\",\\\"s\\\":\\\"$undefined\\\",\\\"a\\\":\\\"$undefined\\\",\\\"l\\\":\\\"$undefined\\\",\\\"p\\\":\\\"$undefined\\\",\\\"d\\\":\\\"$undefined\\\",\\\"b\\\":\\\"v5-s4Q7a6XtxtrETUJlIO\\\"}\\n13:\\\"$Sreact.fragment\\\"\\n15:\\\"PwaRuntimeManager\\\"\\n16:I[61429,[\\\"$1\\\"],\\\"$15\\\"]\\n17:\\\"BackNavigationProvider\\\"\\n18:I[81079,[\\\"$1\\\"],\\\"$17\\\"]\\n19:I[77763,[\\\"$1\\\"],\\\"default\\\"]\\n1a:I[92580,[\\\"$1\\\"],\\\"default\\\"]\\n1c:\\\"/_next/static/chunks/108p-oacvi3sa.js\\\"\\n1d:\\\"/_next/static/chunks/1ko8b1a7hh4uh.js\\\"\\n1e:\\\"/_next/static/chunks/2bzb6i_r5v-45.js\\\"\\n1f:\\\"/_next/static/chunks/3xxmu0ujk59j1.js\\\"\\n20:\\\"/_next/static/chunks/1_8soqubagpio.js\\\"\\n21:I[11774,[\\\"$1\\\",\\\"$1c\\\",\\\"$1d\\\",\\\"$1e\\\",\\\"$1f\\\",\\\"$20\\\"],\\\"OfflinePwaEntry\\\"]\\n22:I[42948,[\\\"$1\\\"],\\\"OutletBoundary\\\"]\\n23:\\\"$Sreact.suspense\\\"\\n25:\\\"ViewportBoundary\\\"\\n26:I[42948,[\\\"$1\\\"],\\\"$25\\\"]\\n28:\\\"MetadataBoundary\\\"\\n29:I[42948,[\\\"$1\\\"],\\\"$28\\\"]\\n7:[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-8 h-2 rounded-xs bg-[var(--bg-surface-subtle)]\\\"}]\\n8:[\\\"$\\\",\\\"div\\\",\\\"4\\\",{\\\"className\\\":\\\"flex flex-col items-center gap-1 py-1 px-3\\\",\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-5 h-5 rounded-md bg-[var(--bg-surface-subtle)]\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"className\\\":\\\"w-8 h-2 rounded-xs bg-[var(--bg-surface-subtle)]\\\"}]]}]\\n9:[\\\"$\\\",\\\"script\\\",\\\"script-0\\\",{\\\"src\\\":\\\"/_next/static/chunks/28ynrhqgm22c0.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}]\\n14:T78f,\\n              (function() {\\n                try {\\n                  var saved = localStorage.getItem('theme');\\n                  var root = document.documentElement;\\n                  var resolvedTheme = saved === 'light' ? 'light' : 'dark';\\n                  if (resolvedTheme === 'light') {\\n                    root.classList.remove('dark');\\n                    root.classList.add('light');\\n                  } else {\\n                    root.classList.remove('light');\\n                    root.classList.add('dark');\\n                  }\\n                  root.setAttribute('data-theme', resolvedTheme);\\n                  root.style.colorScheme = resolvedTheme;\\n                  var themeColor = resolvedTheme === 'light' ? '#FBFBF9' : '#0C0A09';\\n                  var metaTags = document.querySelectorAll('meta[name=\\\"theme-color\\\"]');\\n                  metaTags.forEach(function(tag) {\\n                    tag.removeAttribute('media');\\n                    tag.setAttribute('content', themeColor);\\n                  });\\n                } catch (e) {\\n                  document.documentElement.classList.add('dark');\\n                  document.documentElement.setAttribute('data-theme', 'dark');\\n                  document.documentElement.style.colorScheme = 'dark';\\n                }\\n                try {\\n                  window.addEventListener('beforeinstallprompt', function(e) {\\n                    e.preventDefault();\\n                    window.__arthDeferredInstallPrompt = e;\\n                    window.dispatchEvent(new Event('arth:pwa-installable'));\\n                  });\\n                  window.addEventListener('appinstalled', function() {\\n                    window.__arthDeferredInstallPrompt = null;\\n                    window.__arthPwaInstalled = true;\\n                    window.dispatchEvent(new Event('arth:pwa-installed'));\\n                  });\\n                } catch (e) {}\\n              })();\\n            a:[\\\"$\\\",\\\"$13\\\",\\\"c\\\",{\\\"children\\\":[[[\\\"$\\\",\\\"link\\\",\\\"0\\\",{\\\"rel\\\":\\\"stylesheet\\\",\\\"href\\\":\\\"/_next/static/chunks/33iyow9c1gsv4.css\\\",\\\"precedence\\\":\\\"next\\\",\\\"crossOrigin\\\":\\\"$undefined\\\",\\\"nonce\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"script\\\",\\\"script-0\\\",{\\\"src\\\":\\\"/_next/static/chunks/37y9m50abarst.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}]],[\\\"$\\\",\\\"html\\\",null,{\\\"lang\\\":\\\"en\\\",\\\"className\\\":\\\"MOT0tq_variable FlyLvG_variable h-full antialiased\\\",\\\"suppressHydrationWarning\\\":true,\\\"children\\\":[[\\\"$\\\",\\\"head\\\",null,{\\\"children\\\":[\\\"$\\\",\\\"script\\\",null,{\\\"dangerouslySetInnerHTML\\\":{\\\"__html\\\":\\\"$14\\\"}}]}],[\\\"$\\\",\\\"body\\\",null,{\\\"className\\\":\\\"min-h-full flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]\\\",\\\"children\\\":[[\\\"$\\\",\\\"$L16\\\",null,{}],[\\\"$\\\",\\\"$L18\\\",null,{\\\"children\\\":[\\\"$\\\",\\\"$L19\\\",null,{\\\"parallelRouterKey\\\":\\\"children\\\",\\\"error\\\":\\\"$undefined\\\",\\\"errorStyles\\\":\\\"$undefined\\\",\\\"errorScripts\\\":\\\"$undefined\\\",\\\"template\\\":[\\\"$\\\",\\\"$L1a\\\",null,{}],\\\"templateStyles\\\":\\\"$undefined\\\",\\\"templateScripts\\\":\\\"$undefined\\\",\\\"notFound\\\":[[[\\\"$\\\",\\\"title\\\",null,{\\\"children\\\":\\\"404: This page could not be found.\\\"}],[\\\"$\\\",\\\"div\\\",null,{\\\"style\\\":{\\\"fontFamily\\\":\\\"system-ui,\\\\\\\"Segoe UI\\\\\\\",Roboto,Helvetica,Arial,sans-serif,\\\\\\\"Apple Color Emoji\\\\\\\",\\\\\\\"Segoe UI Emoji\\\\\\\"\\\",\\\"height\\\":\\\"100vh\\\",\\\"textAlign\\\":\\\"center\\\",\\\"display\\\":\\\"flex\\\",\\\"flexDirection\\\":\\\"column\\\",\\\"alignItems\\\":\\\"center\\\",\\\"justifyContent\\\":\\\"center\\\"},\\\"children\\\":[\\\"$\\\",\\\"div\\\",null,{\\\"children\\\":[[\\\"$\\\",\\\"style\\\",null,{\\\"dangerouslySetInnerHTML\\\":{\\\"__html\\\":\\\"body{color:#000;background:#fff;margin:0}.next-error-h1{border-right:1px solid rgba(0,0,0,.3)}@media (prefers-color-scheme:dark){body{color:#fff;background:#000}.next-error-h1{border-right:1px solid rgba(255,255,255,.3)}}\\\"}}],[\\\"$\\\",\\\"h1\\\",null,{\\\"className\\\":\\\"next-error-h1\\\",\\\"style\\\":{\\\"display\\\":\\\"inline-block\\\",\\\"margin\\\":\\\"0 20px 0 0\\\",\\\"padding\\\":\\\"0 23px 0 0\\\",\\\"fontSize\\\":24,\\\"fontWeight\\\":500,\\\"verticalAlign\\\":\\\"top\\\",\\\"lineHeight\\\":\\\"49px\\\"},\\\"children\\\":404}],[\\\"$\\\",\\\"div\\\",null,{\\\"style\\\":{\\\"display\\\":\\\"inline-block\\\"},\\\"children\\\":\\\"$L1b\\\"}]]}]}]],[]],\\\"forbidden\\\":\\\"$undefined\\\",\\\"unauthorized\\\":\\\"$undefined\\\"}]}]]}]]}]]}]\\nc:[\\\"$\\\",\\\"$13\\\",\\\"c\\\",{\\\"children\\\":[null,[\\\"$\\\",\\\"$L19\\\",null,{\\\"parallelRouterKey\\\":\\\"children\\\",\\\"error\\\":\\\"$undefined\\\",\\\"errorStyles\\\":\\\"$undefined\\\",\\\"errorScripts\\\":\\\"$undefined\\\",\\\"template\\\":[\\\"$\\\",\\\"$L1a\\\",null,{}],\\\"templateStyles\\\":\\\"$undefined\\\",\\\"templateScripts\\\":\\\"$undefined\\\",\\\"notFound\\\":\\\"$undefined\\\",\\\"forbidden\\\":\\\"$undefined\\\",\\\"unauthorized\\\":\\\"$undefined\\\"}]]}]\\nf:[\\\"$\\\",\\\"$13\\\",\\\"c\\\",{\\\"children\\\":[[\\\"$\\\",\\\"$L21\\\",null,{}],[[\\\"$\\\",\\\"script\\\",\\\"script-0\\\",{\\\"src\\\":\\\"/_next/static/chunks/108p-oacvi3sa.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"script\\\",\\\"script-1\\\",{\\\"src\\\":\\\"/_next/static/chunks/1ko8b1a7hh4uh.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"script\\\",\\\"script-2\\\",{\\\"src\\\":\\\"/_next/static/chunks/2bzb6i_r5v-45.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"script\\\",\\\"script-3\\\",{\\\"src\\\":\\\"/_next/static/chunks/3xxmu0ujk59j1.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"script\\\",\\\"script-4\\\",{\\\"src\\\":\\\"/_next/static/chunks/1_8soqubagpio.js\\\",\\\"async\\\":true,\\\"nonce\\\":\\\"$undefined\\\"}]],[\\\"$\\\",\\\"$L22\\\",null,{\\\"children\\\":[\\\"$\\\",\\\"$23\\\",null,{\\\"name\\\":\\\"Next.MetadataOutlet\\\",\\\"children\\\":\\\"$@24\\\"}]}]]}]\\n10:[\\\"$\\\",\\\"$13\\\",\\\"h\\\",{\\\"children\\\":[null,[\\\"$\\\",\\\"$L26\\\",null,{\\\"children\\\":\\\"$L27\\\"}],[\\\"$\\\",\\\"$L29\\\",null,{\\\"children\\\":[[\\\"$\\\",\\\"div\\\",null,{\\\"hidden\\\":true,\\\"children\\\":[\\\"$\\\",\\\"$23\\\",null,{\\\"name\\\":\\\"Next.Metadata\\\",\\\"children\\\":\\\"$L2a\\\"}]}],null]}],[\\\"$\\\",\\\"meta\\\",null,{\\\"name\\\":\\\"next-size-adjust\\\",\\\"content\\\":\\\"\\\"}]]}]\\n12:[\\\"$\\\",\\\"link\\\",\\\"0\\\",{\\\"rel\\\":\\\"stylesheet\\\",\\\"href\\\":\\\"/_next/static/chunks/33iyow9c1gsv4.css\\\",\\\"precedence\\\":\\\"next\\\",\\\"crossOrigin\\\":\\\"$undefined\\\",\\\"nonce\\\":\\\"$undefined\\\"}]\\nd:C\\n1b:[\\\"$\\\",\\\"h2\\\",null,{\\\"style\\\":{\\\"fontSize\\\":14,\\\"fontWeight\\\":400,\\\"lineHeight\\\":\\\"49px\\\",\\\"margin\\\":0},\\\"children\\\":\\\"This page could not be found.\\\"}]\\n27:[[\\\"$\\\",\\\"meta\\\",\\\"0\\\",{\\\"charSet\\\":\\\"utf-8\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"1\\\",{\\\"name\\\":\\\"viewport\\\",\\\"content\\\":\\\"width=device-width, initial-scale=1, viewport-fit=cover\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"2\\\",{\\\"name\\\":\\\"theme-color\\\",\\\"content\\\":\\\"#FBFBF9\\\",\\\"media\\\":\\\"(prefers-color-scheme: light)\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"3\\\",{\\\"name\\\":\\\"theme-color\\\",\\\"content\\\":\\\"#0C0A09\\\",\\\"media\\\":\\\"(prefers-color-scheme: dark)\\\"}]]\\n2b:I[25250,[\\\"$1\\\"],\\\"IconMark\\\"]\\n24:null\\n2a:[[\\\"$\\\",\\\"title\\\",\\\"0\\\",{\\\"children\\\":\\\"SpendSense — Personal Finance\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"1\\\",{\\\"name\\\":\\\"description\\\",\\\"content\\\":\\\"A clear, private-first personal finance workspace for tracking Indian income and spending, reviewing transactions, and organizing financial documents.\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"2\\\",{\\\"name\\\":\\\"application-name\\\",\\\"content\\\":\\\"SpendSense\\\"}],[\\\"$\\\",\\\"link\\\",\\\"3\\\",{\\\"rel\\\":\\\"manifest\\\",\\\"href\\\":\\\"/manifest.webmanifest\\\",\\\"crossOrigin\\\":\\\"$undefined\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"4\\\",{\\\"name\\\":\\\"mobile-web-app-capable\\\",\\\"content\\\":\\\"yes\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"5\\\",{\\\"name\\\":\\\"apple-mobile-web-app-title\\\",\\\"content\\\":\\\"SpendSense\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"6\\\",{\\\"name\\\":\\\"apple-mobile-web-app-status-bar-style\\\",\\\"content\\\":\\\"default\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"7\\\",{\\\"property\\\":\\\"og:title\\\",\\\"content\\\":\\\"SpendSense — Personal Finance\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"8\\\",{\\\"property\\\":\\\"og:description\\\",\\\"content\\\":\\\"Track income and spending, review transaction suggestions, and organize financial documents.\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"9\\\",{\\\"property\\\":\\\"og:site_name\\\",\\\"content\\\":\\\"SpendSense\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"10\\\",{\\\"property\\\":\\\"og:image\\\",\\\"content\\\":\\\"https://arth-9h3f.vercel.app/brand/spendsense-og.png\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"11\\\",{\\\"property\\\":\\\"og:image:width\\\",\\\"content\\\":\\\"1200\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"12\\\",{\\\"property\\\":\\\"og:image:height\\\",\\\"content\\\":\\\"630\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"13\\\",{\\\"property\\\":\\\"og:image:alt\\\",\\\"content\\\":\\\"SpendSense personal finance\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"14\\\",{\\\"property\\\":\\\"og:type\\\",\\\"content\\\":\\\"website\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"15\\\",{\\\"name\\\":\\\"twitter:card\\\",\\\"content\\\":\\\"summary_large_image\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"16\\\",{\\\"name\\\":\\\"twitter:title\\\",\\\"content\\\":\\\"SpendSense — Personal Finance\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"17\\\",{\\\"name\\\":\\\"twitter:description\\\",\\\"content\\\":\\\"Track income and spending, review transaction suggestions, and organize financial documents.\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"18\\\",{\\\"name\\\":\\\"twitter:image\\\",\\\"content\\\":\\\"https://arth-9h3f.vercel.app/brand/spendsense-og.png\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"19\\\",{\\\"name\\\":\\\"twitter:image:alt\\\",\\\"content\\\":\\\"SpendSense personal finance\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"20\\\",{\\\"name\\\":\\\"twitter:image:width\\\",\\\"content\\\":\\\"1200\\\"}],[\\\"$\\\",\\\"meta\\\",\\\"21\\\",{\\\"name\\\":\\\"twitter:image:height\\\",\\\"content\\\":\\\"630\\\"}],[\\\"$\\\",\\\"link\\\",\\\"22\\\",{\\\"rel\\\":\\\"icon\\\",\\\"href\\\":\\\"/favicon.ico?favicon.2fgjjepvqf8y4.ico\\\",\\\"sizes\\\":\\\"48x48\\\",\\\"type\\\":\\\"image/x-icon\\\"}],[\\\"$\\\",\\\"link\\\",\\\"23\\\",{\\\"rel\\\":\\\"icon\\\",\\\"href\\\":\\\"/favicon.svg\\\",\\\"type\\\":\\\"image/svg+xml\\\"}],[\\\"$\\\",\\\"link\\\",\\\"24\\\",{\\\"rel\\\":\\\"icon\\\",\\\"href\\\":\\\"/favicon.ico\\\",\\\"sizes\\\":\\\"16x16 32x32 48x48\\\",\\\"type\\\":\\\"image/x-icon\\\"}],[\\\"$\\\",\\\"link\\\",\\\"25\\\",{\\\"rel\\\":\\\"icon\\\",\\\"href\\\":\\\"/icons/icon-192x192.png\\\",\\\"sizes\\\":\\\"192x192\\\",\\\"type\\\":\\\"image/png\\\"}],[\\\"$\\\",\\\"link\\\",\\\"26\\\",{\\\"rel\\\":\\\"icon\\\",\\\"href\\\":\\\"/icons/icon-512x512.png\\\",\\\"sizes\\\":\\\"512x512\\\",\\\"type\\\":\\\"image/png\\\"}],[\\\"$\\\",\\\"link\\\",\\\"27\\\",{\\\"rel\\\":\\\"apple-touch-icon\\\",\\\"href\\\":\\\"/icons/apple-touch-icon.png\\\",\\\"sizes\\\":\\\"180x180\\\",\\\"type\\\":\\\"image/png\\\"}],[\\\"$\\\",\\\"$L2b\\\",\\\"28\\\",{}]]\\n\"])</script></body></html>";
const RUNTIME_DB = 'arth_sw_runtime_v1';
const RUNTIME_DB_VERSION = 1;
const ALLOWED_RUNTIME_MODES = [
  'desktop-web',
  'mobile-web',
  'installed-mobile-pwa',
  'installed-desktop-pwa',
];

function isInstalledPwaMode(mode) {
  return mode === 'installed-mobile-pwa' || mode === 'installed-desktop-pwa';
}

function openRuntimeDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(RUNTIME_DB, RUNTIME_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('clients')) db.createObjectStore('clients', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('state')) db.createObjectStore('state', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeRuntime(storeName, value) {
  const db = await openRuntimeDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function getRuntime(storeName, key) {
  const db = await openRuntimeDb();
  const value = await new Promise((resolve) => {
    const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
  db.close();
  return value;
}

async function getClientMode(clientId) {
  if (!clientId) return null;
  try {
    const record = await getRuntime('clients', clientId);
    return record?.runtimeMode || null;
  } catch {
    return null;
  }
}

function offlineHtml(title, message, retry = true) {
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0D0D0F"><title>' + title + '</title><style>body{margin:0;background:#0D0D0F;color:#F5F5F4;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}.card{width:min(100%,380px);background:#141416;border:1px solid #333;border-radius:16px;padding:28px 24px;text-align:center}p{font-size:14px;color:#bbb;line-height:1.55}button{margin-top:12px;background:#fff;color:#000;border:0;border-radius:8px;padding:10px 18px;font-weight:600;cursor:pointer}</style></head><body><main class="card"><h1>' + title + '</h1><p>' + message + '</p>' + (retry ? '<button onclick="location.reload()">Try again</button>' : '') + '</main></body></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        await cache.add(new Request('/offline', { cache: 'reload' }));
      } catch (err) {
        console.warn('[sw] Could not precache /offline directly:', err);
      }
      try {
        await cache.addAll(PRECACHE_ASSETS);
      } catch (err) {
        console.warn('[sw] Precache batch failed, attempting resilient caching:', err);
        await Promise.allSettled(
          PRECACHE_ASSETS.map((asset) =>
            cache.add(new Request(asset, { cache: 'reload' })).catch(() => {})
          )
        );
      }
    })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'GET_VERSION') event.ports[0]?.postMessage({ version: SW_VERSION, cacheName: CACHE_NAME });
  if (data.type === 'CLASSIFY_CLIENT' && event.source?.id) {
    if (ALLOWED_RUNTIME_MODES.includes(data.runtimeMode)) {
      event.waitUntil(storeRuntime('clients', { id: event.source.id, runtimeMode: data.runtimeMode, updatedAt: Date.now() }));
    }
  }
  if (data.type === 'CACHE_SHELL_ASSETS' && Array.isArray(data.urls)) {
    const safeUrls = data.urls
      .filter((u) => typeof u === 'string' && u.startsWith('/_next/static/'))
      .slice(0, 60);
    if (safeUrls.length > 0) {
      event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
          Promise.allSettled(
            safeUrls.map(async (assetUrl) => {
              const isImmutable =
                PRECACHE_ASSETS.includes(assetUrl) || /[.-][a-f0-9]{8,}\./i.test(assetUrl);
              const existing = isImmutable ? await cache.match(assetUrl) : null;
              if (existing) return;
              const res = await fetch(assetUrl, { cache: 'no-cache' });
              if (res.ok) await cache.put(assetUrl, res);
            })
          )
        )
      );
    }
  }
  if (data.type === 'PWA_PREPARED') event.waitUntil(storeRuntime('state', { key: 'pwa-prepared', value: true }));
  if (data.type === 'PWA_SIGNED_OUT') event.waitUntil(storeRuntime('state', { key: 'pwa-prepared', value: false }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('arth-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/login')) return;
  if (url.pathname === '/sw.js' || url.pathname === '/version.json') return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const mode = await getClientMode(event.clientId);
      try {
        const response = await fetch(request);
        // Never cache authenticated or personalized navigation HTML responses.
        if (isInstalledPwaMode(mode) && event.resultingClientId) {
          await storeRuntime('clients', { id: event.resultingClientId, runtimeMode: mode, updatedAt: Date.now() });
        }
        return response;
      } catch {
        const prepared = await getRuntime('state', 'pwa-prepared').catch(() => null);
        // Serve the static /offline bootstrap only to installed PWA clients (or cold-started
        // windows when an installed PWA session has prepared offline storage; OfflinePwaEntry
        // re-verifies display-mode: standalone before restoring any user session).
        const allowOfflineEntry =
          isInstalledPwaMode(mode) || (!mode && Boolean(prepared?.value));

        if (allowOfflineEntry) {
          const cached =
            (await caches.open(CACHE_NAME).then((cache) => cache.match('/offline')).catch(() => null)) ||
            (await caches.match('/offline')) ||
            (await caches.match('/offline.html'));
          if (cached) return cached;
          if (FALLBACK_OFFLINE_HTML) {
            return new Response(FALLBACK_OFFLINE_HTML, {
              headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
            });
          }
          return offlineHtml(
            'SpendSense is offline',
            'The offline app shell is not cached on this device. Reconnect to open SpendSense; previously loaded financial records remain stored locally and will sync when online.'
          );
        }
        return offlineHtml(
          'Connection required',
          'This web session needs an internet connection. Check your connection and try again.'
        );
      }
    })());
    return;
  }

  // Manifest stays network-first so updated app metadata/icons arrive immediately when online.
  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request, { cache: 'no-cache' });
        if (response.ok) void cache.put(request, response.clone());
        return response;
      } catch {
        const cached = await cache.match(request);
        return cached || Response.error();
      }
    })());
    return;
  }

  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/fonts/')
  ) {
    const isImmutableHashed =
      PRECACHE_ASSETS.includes(url.pathname) || /[.-][a-f0-9]{8,}\./i.test(url.pathname);

    if (isImmutableHashed) {
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        const update = fetch(request).then((response) => {
          if (response.ok) void cache.put(request, response.clone());
          return response;
        }).catch(() => cached);
        return cached || update;
      })());
    } else {
      // Unhashed stylesheets, dev chunks, and icons use network-first so desktop PWAs
      // never get pinned to stale theme CSS across restarts while preserving offline cache.
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const response = await fetch(request, { cache: 'no-cache' });
          if (response.ok) void cache.put(request, response.clone());
          return response;
        } catch {
          const cached = await cache.match(request);
          return cached || Response.error();
        }
      })());
    }
  }
});
