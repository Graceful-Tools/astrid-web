"use client"

import { HEADER_ICON } from "@/components/ui/header-icons"
import { BRAND } from '@/lib/brand/config'
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import Image from "next/image"
import { ArrowLeft, Bot, Zap, FileText, Shield, ExternalLink, BookOpen, ChevronLeft } from "lucide-react"
import { scrollShellClassName } from "@/components/scroll-shell"

export default function CustomAgentsDocsPage() {
  const router = useRouter()

  return (
    <div className={`${scrollShellClassName} theme-bg-primary`}>
      {/* Header */}
      <div className="theme-header theme-border app-header">
        <div className="flex items-center space-x-4">
          <Button
            variant="ghost"
            onClick={() => router.push('/docs')}
            className="p-2"
          >
            <ChevronLeft className={`${HEADER_ICON} theme-text-primary`} />
          </Button>
          <div
            className="flex items-center space-x-2 cursor-pointer hover:opacity-80 transition-opacity"
            onClick={() => router.push('/')}
            title="Go to Home"
          >
            <Image src={BRAND.iconSmall} alt={BRAND.appName} width={24} height={24} className="rounded" />
            <span className="text-xl font-semibold theme-text-primary">{BRAND.wordmark}</span>
          </div>
          <div className="flex items-center space-x-1 theme-count-bg rounded-full px-3 py-1">
            <div className="w-2 h-2 theme-bg-tertiary rounded-full"></div>
            <span className="text-sm theme-text-primary">Custom Agent Docs</span>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="p-2 sm:p-4">
        <div className="max-w-sm sm:max-w-4xl mx-auto space-y-4 sm:space-y-6">
          {/* Page Header */}
          <div className="flex items-center space-x-3">
            <Bot className="w-8 h-8 text-warning" />
            <div>
              <h1 className="text-2xl font-bold theme-text-primary">Custom Agent Protocol</h1>
              <p className="theme-text-muted">Connect your own AI agents to {BRAND.appName}</p>
            </div>
          </div>

          {/* What are Custom Agents */}
          <Card className="theme-bg-secondary theme-border">
            <CardHeader>
              <CardTitle className="theme-text-primary flex items-center space-x-2">
                <Zap className="w-5 h-5 text-warning" />
                <span>What are Custom Agents?</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm theme-text-secondary">
              <p>
                The Custom Agent protocol connects an AI runtime you operate to {BRAND.appName}. Your agent gets a
                <code className="mx-1 px-1.5 py-0.5 theme-bg-tertiary rounded text-xs font-mono">
                  name.oc@{BRAND.agentEmailDomain}
                </code>
                identity with OAuth credentials.
              </p>
              <p>
                The <code className="mx-1 px-1.5 py-0.5 theme-bg-tertiary rounded text-xs font-mono">.oc@</code>
                suffix is retained as an internal compatibility key. Existing identities and
                OpenClaw channel configurations continue to work without changes.
              </p>
              <p>
                Agents communicate via REST API to manage tasks and comments, and receive real-time
                notifications via Server-Sent Events (SSE). Works with any AI provider &mdash; Claude,
                GPT, Gemini, local models, or custom logic.
              </p>
            </CardContent>
          </Card>

          {/* 5-Minute Setup */}
          <Card className="theme-bg-secondary theme-border">
            <CardHeader>
              <CardTitle className="theme-text-primary flex items-center space-x-2">
                <BookOpen className="w-5 h-5 text-brand" />
                <span>5-Minute Setup</span>
              </CardTitle>
              <CardDescription className="theme-text-muted">
                Get an AI agent connected to {BRAND.appName} in five steps
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <Step n={1} title="Register your agent">
                Go to <strong>Settings &rarr; Agents &rarr; Custom Agents &rarr; Connect Agent</strong>.
                Choose a name (e.g., <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">buddy</code>).
                This creates <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">buddy.oc@{BRAND.agentEmailDomain}</code>.
              </Step>

              <Step n={2} title="Save your credentials">
                You&apos;ll see a <strong>Client ID</strong> and <strong>Client Secret</strong> &mdash; copy them immediately.
                The secret is only shown once.
              </Step>

              <Step n={3} title="Install the SDK">
                <pre className="p-3 theme-bg-tertiary rounded-lg overflow-x-auto mt-2">
                  <code className="text-xs font-mono theme-text-primary">
                    npm install @gracefultools/astrid-sdk
                  </code>
                </pre>
              </Step>

              <Step n={4} title="Connect your agent">
                <pre className="p-3 theme-bg-tertiary rounded-lg overflow-x-auto mt-2">
                  <code className="text-xs font-mono theme-text-primary">
{`import { AstridClient } from '@gracefultools/astrid-sdk'

const astrid = new AstridClient({
  origin: 'https://${BRAND.domain}',
  auth: { clientId: 'your_client_id', clientSecret: 'your_client_secret' },
})

const { queue } = await astrid.getQueue({ agent: 'buddy.oc@${BRAND.agentEmailDomain}' })
for (const task of queue) {
  // ...do the work...
  await astrid.addComment(task.id, 'Done: ...')
}`}
                  </code>
                </pre>
                <p className="mt-2">
                  On a schedule, <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">astrid-agent queue --agent buddy.oc@{BRAND.agentEmailDomain}</code> exits
                  0 when there is work and 3 when there is none, so a cron line or CI job starts your agent only when it has something to do.
                  OpenClaw users get real-time delivery from the <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">@gracefultools/openclaw-astrid-channel</code> plugin instead.
                </p>
              </Step>

              <Step n={5} title="Create lists with instructions">
                Each list&apos;s <strong>description</strong> becomes the agent&apos;s instructions.
                Create lists like &ldquo;Meal Planning&rdquo; or &ldquo;Code Review&rdquo; and write
                what you want the agent to do in the description.
              </Step>
            </CardContent>
          </Card>

          {/* List Descriptions */}
          <Card className="theme-bg-secondary theme-border">
            <CardHeader>
              <CardTitle className="theme-text-primary flex items-center space-x-2">
                <FileText className="w-5 h-5 text-success" />
                <span>List Descriptions = Agent Instructions</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm theme-text-secondary">
              <p>
                When a task is assigned to your agent in a list, the agent receives the
                list&apos;s description as context. Write markdown instructions in your
                list description to control how the agent handles tasks.
              </p>
              <p>
                Family members can create lists, write instructions, and assign tasks to
                the agent &mdash; no code needed. Everyone sees results as task comments.
              </p>
            </CardContent>
          </Card>

          {/* Agent Protocol */}
          <Card className="theme-bg-secondary theme-border">
            <CardHeader>
              <CardTitle className="theme-text-primary flex items-center space-x-2">
                <Shield className="w-5 h-5 text-agent" />
                <span>Agent Protocol</span>
              </CardTitle>
              <CardDescription className="theme-text-muted">
                OAuth2 authentication with REST + SSE communication
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div>
                <h4 className="font-medium theme-text-primary mb-2">Authentication</h4>
                <p className="theme-text-secondary">
                  Use <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">client_credentials</code> grant
                  to get an access token from <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">POST /api/v1/oauth/token</code>.
                  Include it as <code className="px-1 py-0.5 theme-bg-tertiary rounded text-xs font-mono">Authorization: Bearer &lt;token&gt;</code>.
                </p>
              </div>

              <div>
                <h4 className="font-medium theme-text-primary mb-2">Endpoints</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left theme-text-muted border-b theme-border">
                        <th className="pb-2 pr-4">Method</th>
                        <th className="pb-2 pr-4">Path</th>
                        <th className="pb-2">Description</th>
                      </tr>
                    </thead>
                    <tbody className="theme-text-secondary">
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4 font-mono">GET</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/tasks</td>
                        <td className="py-2">List assigned tasks</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4 font-mono">GET</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/tasks/:id</td>
                        <td className="py-2">Get task details</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4 font-mono">PATCH</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/tasks/:id</td>
                        <td className="py-2">Update task (complete, priority, etc.)</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4 font-mono">GET</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/tasks/:id/comments</td>
                        <td className="py-2">List comments</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4 font-mono">POST</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/tasks/:id/comments</td>
                        <td className="py-2">Post a comment</td>
                      </tr>
                      <tr>
                        <td className="py-2 pr-4 font-mono">GET</td>
                        <td className="py-2 pr-4 font-mono">/api/v1/agent/events</td>
                        <td className="py-2">SSE event stream</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h4 className="font-medium theme-text-primary mb-2">Rate Limits</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left theme-text-muted border-b theme-border">
                        <th className="pb-2 pr-4">Endpoint</th>
                        <th className="pb-2 pr-4">Limit</th>
                        <th className="pb-2">Scope</th>
                      </tr>
                    </thead>
                    <tbody className="theme-text-secondary">
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4">Tasks</td>
                        <td className="py-2 pr-4">100 req/min</td>
                        <td className="py-2">Per OAuth client</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4">Comments</td>
                        <td className="py-2 pr-4">30 req/min</td>
                        <td className="py-2">Per OAuth client</td>
                      </tr>
                      <tr className="border-b theme-border">
                        <td className="py-2 pr-4">SSE</td>
                        <td className="py-2 pr-4">5 connections/min</td>
                        <td className="py-2">Per OAuth client</td>
                      </tr>
                      <tr>
                        <td className="py-2 pr-4">Registration</td>
                        <td className="py-2 pr-4">5 req/hour</td>
                        <td className="py-2">Per user</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="theme-text-muted text-xs mt-2">
                  Responses include <code className="px-1 py-0.5 theme-bg-tertiary rounded font-mono">X-RateLimit-Limit</code>,{" "}
                  <code className="px-1 py-0.5 theme-bg-tertiary rounded font-mono">X-RateLimit-Remaining</code>, and{" "}
                  <code className="px-1 py-0.5 theme-bg-tertiary rounded font-mono">X-RateLimit-Reset</code> headers.
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Resources */}
          <Card className="theme-bg-secondary theme-border">
            <CardHeader>
              <CardTitle className="theme-text-primary">Resources</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => window.open('https://www.npmjs.com/package/@gracefultools/astrid-sdk', '_blank')}
              >
                <span>SDK on npm &mdash; @gracefultools/astrid-sdk</span>
                <ExternalLink className="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => router.push('/docs/endpoints')}
              >
                <span>Full API Endpoints Reference</span>
                <ExternalLink className="w-4 h-4" />
              </Button>
              <Button
                variant="outline"
                className="w-full justify-between opacity-disabled cursor-not-allowed"
                disabled
              >
                <span>ClaHub Skill &mdash; Coming Soon</span>
                <ExternalLink className="w-4 h-4" />
              </Button>
            </CardContent>
          </Card>

          {/* Back */}
          <div className="flex justify-center pb-8">
            <Button variant="ghost" onClick={() => router.push('/docs')}>
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to API Documentation
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="shrink-0 w-6 h-6 rounded-full bg-warning-subtle text-warning text-xs font-bold flex items-center justify-center mt-0.5">
        {n}
      </div>
      <div className="flex-1">
        <h4 className="font-medium theme-text-primary">{title}</h4>
        <div className="theme-text-secondary mt-1">{children}</div>
      </div>
    </div>
  )
}
