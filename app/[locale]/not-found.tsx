import { getTranslations } from 'next-intl/server'
import { scrollShellClassName } from '@/components/scroll-shell'

export default async function NotFound() {
  const t = await getTranslations('errorPages')
  return (
    <div className={`${scrollShellClassName} theme-bg-primary`}>
      <div className="min-h-full flex items-center justify-center p-4">
        <div className="text-center">
          <h1 className="text-6xl font-bold theme-text-primary mb-4">404</h1>
          <h2 className="text-2xl font-semibold theme-text-secondary mb-4">{t('notFoundTitle')}</h2>
          <p className="theme-text-secondary mb-8">
            {t('notFoundDescription')}
          </p>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- this page is in every route's first load, and next/link with it (ADEV-1611) */}
          <a
            href="/"
            className="inline-flex items-center justify-center px-6 py-3 bg-[rgb(var(--theme-accent))] hover:bg-[rgb(var(--theme-accent-hover))] text-[rgb(var(--theme-accent-text))] font-medium rounded-xl transition-colors"
          >
            {t('notFoundGoHome')}
          </a>
        </div>
      </div>
    </div>
  )
}
