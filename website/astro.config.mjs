// @ts-check
import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'
import starlightLinksValidator from 'starlight-links-validator'
import { satteri } from '@astrojs/markdown-satteri'
import { buildSidebar, newTabPlugin, repoPagesPlugin } from './src/lib/build-docs.mjs'
import { memoryCostPlugin } from './src/lib/memory-cost.mjs'
import { imageTags } from './src/lib/social.mjs'

export default defineConfig({
  // Used for canonical URLs and the sitemap.
  site: 'https://kothar.sh',
  // Static files only: no SSR adapter, nothing Cloudflare-specific.
  output: 'static',
  trailingSlash: 'ignore',
  // No dev toolbar over the pages while working on them.
  devToolbar: { enabled: false },
  markdown: { processor: satteri({ mdastPlugins: [repoPagesPlugin, memoryCostPlugin], hastPlugins: [newTabPlugin] }) },
  integrations: [
    starlight({
      title: 'Kothar',
      description: 'A desktop app for running coding agents.',
      favicon: '/favicon.svg',
      head: [
        { tag: 'link', attrs: { rel: 'icon', href: '/favicon.png', type: 'image/png', sizes: '64x64' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
        // The link preview's still (src/lib/social.mjs); Starlight already sets twitter:card to summary_large_image.
        ...imageTags.map(([key, name, content]) => ({ tag: 'meta', attrs: { [key]: name, content } })),
      ],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/billwang7599/kothar' }],
      editLink: { baseUrl: 'https://github.com/billwang7599/kothar/edit/main/website/' },
      customCss: [
        '@fontsource-variable/archivo/wdth.css',
        '@fontsource/ibm-plex-mono/400.css',
        '@fontsource/ibm-plex-mono/600.css',
        './src/styles/theme.css',
      ],
      // The same tabs, GitHub link and Download pill as the Overview and Features pages.
      components: {
        Header: './src/components/StarlightHeader.astro',
        MobileMenuFooter: './src/components/StarlightMobileMenuFooter.astro',
        EditLink: './src/components/StarlightEditLink.astro',
        SocialIcons: './src/components/StarlightSocialIcons.astro',
      },
      // Heading anchors and asides for the repo pages the Build section loads, CONTRIBUTING.md included.
      markdown: { processedDirs: ['..'] },
      // Fails the build on a broken internal link.
      plugins: [starlightLinksValidator()],
      sidebar: [
        { label: 'Start here', items: ['docs', 'docs/getting-started'] },
        {
          label: 'Using Kothar',
          items: [
            'docs/engines',
            'docs/spaces',
            'docs/subagents',
            'docs/memory',
            'docs/permissions',
            'docs/extensions',
            {
              label: 'Core features',
              collapsed: true,
              items: ['docs/extensions/browser', 'docs/extensions/plan', 'docs/extensions/processes', 'docs/extensions/reconnect'],
            },
            {
              // Community extensions from the Marketplace, each in its own repo.
              label: 'Marketplace extensions',
              collapsed: true,
              items: [
                'docs/extensions/usage-limits',
                'docs/extensions/artifacts',
                'docs/extensions/bookmarks',
                'docs/extensions/git',
                'docs/extensions/inspector',
                'docs/extensions/notes',
                'docs/extensions/podcast',
                'docs/extensions/research',
              ],
            },
            'docs/usage',
            'docs/cli',
          ],
        },
        { label: 'Build', items: buildSidebar() },
        { label: 'Help', items: ['docs/faq'] },
      ],
    }),
  ],
})
