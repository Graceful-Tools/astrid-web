"use client"

import { useTranslations } from "@/lib/i18n/client"
import { useState, useEffect, useCallback, useRef } from "react"
import { createPortal } from "react-dom"
import { Button } from "@/components/ui/button"
import { ImageIcon as ImageIcon, FileText, Download, X, ZoomIn, ZoomOut, RotateCcw, Play } from "lucide-react"
import { cn } from "@/lib/utils"
import { isIPadDevice } from "@/lib/layout-detection"

interface SecureAttachmentViewerProps {
  fileId: string
  fileName?: string
  className?: string
  showFileName?: boolean
  /**
   * An attachment that is already fetchable at a plain url, so there is no
   * secure-files record to resolve (task AWTD-803: the legacy `Attachment`
   * model MCP writes). Supplying this skips the lookup entirely — without it
   * the component would ask /api/v1/secure-files for an id that does not exist
   * there and render the 404 as a broken attachment.
   */
  directFile?: { url: string; mimeType: string; fileSize: number }
}

interface SecureFileInfo {
  url: string
  fileName: string
  mimeType: string
  fileSize: number
  expiresIn: number
}

export function SecureAttachmentViewer({
  fileId,
  fileName,
  className,
  showFileName = true,
  directFile
}: SecureAttachmentViewerProps) {
  const { t } = useTranslations()
  // The latest `t` for callbacks: it is a new function every render, and listing it would re-create them.
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })
  const [fileInfo, setFileInfo] = useState<SecureFileInfo | null>(
    directFile
      ? {
          url: directFile.url,
          fileName: fileName || t('attachmentViewer.unknownFile'),
          mimeType: directFile.mimeType,
          fileSize: directFile.fileSize,
          // Never expires: it is not a signed url in the first place.
          expiresIn: 0,
        }
      : null
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const loadedFileRef = useRef<string | null>(null)
  const lastLoadTimeRef = useRef<number>(0)
  const requestInProgressRef = useRef<boolean>(false)

  const loadFileInfo = useCallback(async () => {
    // Rate limiting - prevent calls within 2 seconds
    const now = Date.now()
    if (now - lastLoadTimeRef.current < 2000) return

    // Stronger guard to prevent repeated calls
    if (loading || fileInfo || !fileId || loadedFileRef.current === fileId || requestInProgressRef.current) return

    requestInProgressRef.current = true
    setLoading(true)
    setError(null)
    loadedFileRef.current = fileId
    lastLoadTimeRef.current = now

    try {
      const response = await fetch(`/api/v1/secure-files/${fileId}?info=true`, {
        credentials: 'include' // Include cookies for authentication
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || tRef.current('attachmentViewer.loadFailed'))
      }

      const info = await response.json()
      setFileInfo(info)
    } catch (err) {
      setError(err instanceof Error ? err.message : tRef.current('attachmentViewer.loadFailed'))
      // Reset the loaded ref on error so we can retry
      loadedFileRef.current = null
    } finally {
      setLoading(false)
      requestInProgressRef.current = false
    }
  }, [fileId, loading, fileInfo])

  // Load file info on mount for thumbnail display. A directFile is already
  // resolved, so there is nothing to look up.
  useEffect(() => {
    if (directFile) return
    if (fileId && !fileInfo && !loading && loadedFileRef.current !== fileId) {
      loadFileInfo()
    }
  }, [fileId, loadFileInfo, fileInfo, loading, directFile])

  const isImage = fileInfo?.mimeType.startsWith('image/')
  const isVideo = fileInfo?.mimeType.startsWith('video/')
  const displayName = fileName || fileInfo?.fileName || t('attachmentViewer.unknownFile')

  // Thumbnail view
  const thumbnail = (
    <div className={cn("relative group cursor-pointer w-12 h-12 sm:w-16 sm:h-16 shrink-0", className)}>
      {isImage && fileInfo ? (
        <img
          src={fileInfo.url}
          alt={displayName}
          className="w-full h-full object-cover rounded-lg border-2 border-theme-strong group-hover:border-brand transition-colors"
          onError={(e) => {
            const target = e.target as HTMLImageElement
            target.style.display = 'none'
            target.nextElementSibling?.classList.remove('hidden')
          }}
        />
      ) : null}

      <div className={cn(
        "absolute inset-0 flex items-center justify-center bg-theme-tertiary rounded-lg border-2 border-theme-strong group-hover:border-brand transition-colors",
        isImage && fileInfo ? "hidden" : ""
      )}>
        {loading ? (
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-theme-focus"></div>
        ) : isVideo ? (
          <Play className="w-6 h-6 text-brand" />
        ) : (
          <FileText className="w-6 h-6 text-theme-muted" />
        )}
      </div>

      <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-30 rounded-lg transition-colors flex items-center justify-center">
        <ZoomIn className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
      </div>
    </div>
  )

  if (error) {
    return (
      <div className="flex items-center space-x-2 text-danger">
        <X className="w-4 h-4" />
        <span className="text-sm">{error}</span>
      </div>
    )
  }

  const handleDownload = () => {
    if (fileInfo) {
      const link = document.createElement('a')
      link.href = fileInfo.url
      link.download = displayName
      link.click()
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsModalOpen(false)
    }
  }

  return (
    <>
      <div className="flex items-center space-x-2 min-w-0">
        <div
          onClick={() => {
            setIsModalOpen(true)
          }}
        >
          {thumbnail}
        </div>

        {showFileName && (
          <span className="text-xs sm:text-sm text-theme-secondary truncate">{displayName}</span>
        )}
      </div>

      {/* Full Screen Modal - Optimized for iPad. role="dialog" keeps the task panel outside-click
          handler (TaskManagerView) from closing the task when this portaled overlay is dismissed (ADEV-883). */}
      {isModalOpen && typeof window !== 'undefined' && createPortal((
        <div
          role="dialog"
          aria-modal="true"
          aria-label={displayName}
          className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-modal"
          onClick={() => setIsModalOpen(false)}
          onKeyDown={handleKeyDown}
          tabIndex={-1}
        >
          <div
            // The viewer is dark in every theme, by design: media is looked at on
            // black (surface-inverse), and `dark` makes the tokens inside answer as Dark.
            className={cn(
              // `dark`: this panel is dark in every theme, so tokens inside it answer as Dark.
              "dark relative bg-theme-inverse rounded-lg overflow-hidden flex flex-col",
              // iPad: Use contained modal (not full screen) for better UX
              isIPadDevice()
                ? "w-[90vw] h-[85vh] max-w-4xl"
                : "w-full h-full max-w-7xl max-h-full mx-4 my-4"
            )}
            onClick={(e) => e.stopPropagation()}
          >
            {fileInfo ? (
              <>
                {/* Header */}
                <div className="flex items-center justify-between p-4 border-b border-theme bg-theme-inverse shrink-0">
                  <div className="flex items-center space-x-3 min-w-0 flex-1">
                    {isImage ? (
                      <ImageIcon className="w-5 h-5 text-brand shrink-0" />
                    ) : isVideo ? (
                      <Play className="w-5 h-5 text-category-purple shrink-0" />
                    ) : (
                      <FileText className="w-5 h-5 text-category-green shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <h2 className="text-white font-medium text-lg truncate">{displayName}</h2>
                      <p className="text-theme-muted text-sm">
                        {fileInfo.mimeType} • {(fileInfo.fileSize / 1024 / 1024).toFixed(2)} MB
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2 shrink-0">
                    {isImage && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setZoom(Math.max(0.1, zoom - 0.2))}
                          className="text-theme-muted hover:text-white hidden sm:inline-flex"
                        >
                          <ZoomOut className="w-4 h-4" />
                        </Button>
                        <span className="text-theme-muted text-sm min-w-12 text-center hidden sm:inline">
                          {Math.round(zoom * 100)}%
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setZoom(Math.min(3, zoom + 0.2))}
                          className="text-theme-muted hover:text-white hidden sm:inline-flex"
                        >
                          <ZoomIn className="w-4 h-4" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRotation((rotation + 90) % 360)}
                          className="text-theme-muted hover:text-white hidden sm:inline-flex"
                        >
                          <RotateCcw className="w-4 h-4" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setZoom(1)
                            setRotation(0)
                          }}
                          className="text-theme-muted hover:text-white hidden sm:inline-flex"
                        >
                          {t('actions.reset')}
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={handleDownload}
                      className="text-theme-muted hover:text-white"
                      title={t('actions.download')}
                    >
                      <Download className="w-4 h-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setIsModalOpen(false)}
                      className="text-theme-muted hover:text-white"
                      title={t('attachmentViewer.closeEsc')}
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-hidden bg-theme-secondary flex items-center justify-center">
                  {isImage ? (
                    <div className="w-full h-full flex items-center justify-center p-4">
                      <img
                        src={fileInfo.url}
                        alt={displayName}
                        className="max-w-full max-h-full object-contain transition-transform duration-medium"
                        style={{
                          transform: `scale(${zoom}) rotate(${rotation}deg)`,
                        }}
                      />
                    </div>
                  ) : isVideo ? (
                    <div className="w-full h-full flex items-center justify-center p-4">
                      <video
                        src={fileInfo.url}
                        controls
                        className="max-w-full max-h-full"
                      >
                        {t('attachmentViewer.videoUnsupported')}
                      </video>
                    </div>
                  ) : (
                    <div className="text-center p-8">
                      <FileText className="w-20 h-20 text-theme-muted mx-auto mb-6" />
                      <h3 className="text-white text-xl font-medium mb-2">{displayName}</h3>
                      <p className="text-theme-muted text-sm mb-6">
                        {fileInfo.mimeType} • {(fileInfo.fileSize / 1024 / 1024).toFixed(2)} MB
                      </p>
                      <p className="text-theme-muted mb-8">
                        {t('attachmentViewer.noPreview')}
                      </p>
                      <Button
                        onClick={handleDownload}
                        className="bg-brand hover:bg-brand-hover text-brand-foreground"
                        size="lg"
                      >
                        <Download className="w-5 h-5 mr-2" />
                        {t('attachmentViewer.downloadFile')}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex items-center justify-center h-full">
                <div className="text-center">
                  {loading ? (
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-theme-focus mx-auto mb-4"></div>
                  ) : error ? (
                    <div className="text-danger">
                      <X className="w-12 h-12 mx-auto mb-4" />
                      <p>{error}</p>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      ), document.body)}
    </>
  )
}