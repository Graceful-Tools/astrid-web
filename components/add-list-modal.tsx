"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Card } from "@/components/ui/card"
import { X, Plus, Bot, FileText } from "lucide-react"
import { Github } from "@/components/ui/brand-icons"
import { useTranslations } from "@/lib/i18n/client"
import { CAPABILITIES } from "@/lib/brand/capabilities"
import { GitHubProjectPickerDialog } from "@/components/github/GitHubProjectPickerDialog"
import type { User } from "@/types/task"

interface AddListModalProps {
  onClose: () => void
  onCreateList: (listData: {
    name: string
    description: string
    memberEmails: string[]
  }) => void
  currentUser: User
  /** "Shared with" starts with these people, e.g. a project's members (ADEV-895). */
  initialMemberEmails?: string[]
}

export function AddListModal({ onClose, onCreateList, currentUser, initialMemberEmails }: AddListModalProps) {
  const { t } = useTranslations()
  // GitHub Projects brands: a board can also be an org project (AWTD-1302).
  const [pickingGithubProject, setPickingGithubProject] = useState(false)
  const [listName, setListName] = useState("")
  const [description, setDescription] = useState("")
  const [memberInput, setMemberInput] = useState("")
  const [memberEmails, setMemberEmails] = useState<string[]>(initialMemberEmails ?? [])
  const [isCreating, setIsCreating] = useState(false)

  const handleAddMember = () => {
    const email = memberInput.trim()
    if (email && email.includes('@') && !memberEmails.includes(email)) {
      setMemberEmails([...memberEmails, email])
      setMemberInput("")
    }
  }

  const handleMemberKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleAddMember()
    }
  }

  const handleRemoveMember = (emailToRemove: string) => {
    setMemberEmails(memberEmails.filter(email => email !== emailToRemove))
  }

  const handleCreateList = async () => {
    if (!listName.trim()) return

    setIsCreating(true)
    try {
      await onCreateList({
        name: listName.trim(),
        description: description.trim(),
        memberEmails
      })
      onClose()
    } catch (error) {
      console.error('Error creating list:', error)
    } finally {
      setIsCreating(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose()
    }
  }

  if (pickingGithubProject) {
    return <GitHubProjectPickerDialog open onOpenChange={open => !open && onClose()} />
  }

  return (
    <div 
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50"
      onClick={onClose}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
    >
      <Card 
        className="theme-bg-primary theme-border w-full max-w-md mx-4 p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-semibold theme-text-primary">{t('lists.addModal.title')}</h2>
            <p className="text-sm theme-text-muted mt-1">
              {t('lists.addModal.subtitle')}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="theme-text-muted hover:theme-text-primary"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>

        {CAPABILITIES.githubProjects && (
          <Button
            variant="outline"
            onClick={() => setPickingGithubProject(true)}
            className="w-full mb-6 theme-border theme-text-primary hover:theme-bg-hover"
          >
            <Github className="w-4 h-4 mr-2" />
            {t('githubProjectPicker.entry')}
          </Button>
        )}

        {/* Form */}
        <div className="space-y-4">
          {/* List Name */}
          <div>
            <Label htmlFor="listName" className="theme-text-secondary text-sm font-medium">
              {t('lists.listName')}
            </Label>
            <Input
              id="listName"
              value={listName}
              onChange={(e) => setListName(e.target.value)}
              placeholder={t('lists.addModal.namePlaceholder')}
              className="theme-input theme-text-primary mt-1"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && listName.trim()) {
                  handleCreateList()
                }
              }}
            />
          </div>

          {/* Agent Instructions (Description) */}
          <div>
            <Label htmlFor="description" className="theme-text-secondary text-sm font-medium flex items-center space-x-1.5">
              <FileText className="w-4 h-4" />
              <span>{t('lists.descriptionTitle')}</span>
              <span className="text-xs theme-text-muted font-normal">{t('lists.addModal.optional')}</span>
            </Label>
            <Textarea
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('lists.addModal.descriptionPlaceholder')}
              className="theme-input theme-text-primary mt-1 resize-none text-sm"
              rows={4}
            />
            <div className="flex items-center space-x-1 text-xs theme-text-muted mt-1">
              <Bot className="w-3 h-3" />
              <span>{t('lists.addModal.descriptionHint')}</span>
            </div>
          </div>

          {/* Share With */}
          <div>
            <Label className="theme-text-secondary text-sm font-medium">
              {t('lists.addModal.shareWith')}
            </Label>
            <div className="mt-1 space-y-2">
              <div className="flex space-x-2">
                <Input
                  value={memberInput}
                  onChange={(e) => setMemberInput(e.target.value)}
                  onKeyDown={handleMemberKeyDown}
                  placeholder={t('lists.addModal.sharePlaceholder')}
                  className="theme-input theme-text-primary flex-1"
                />
                <Button
                  onClick={handleAddMember}
                  disabled={!memberInput.trim() || !memberInput.includes('@')}
                  size="sm"
                  className="bg-brand hover:bg-brand-hover text-brand-foreground px-4"
                >
                  {t('actions.add')}
                </Button>
              </div>
              
              {/* Member List */}
              {memberEmails.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-2">
                  {memberEmails.map((email) => (
                    <div
                      key={email}
                      className="flex items-center space-x-2 theme-pill-bg px-3 py-1 rounded-full text-sm"
                    >
                      <span className="theme-text-primary">{email}</span>
                      <button
                        onClick={() => handleRemoveMember(email)}
                        className="theme-text-muted hover:theme-text-primary"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex space-x-3 mt-8">
          <Button
            variant="outline"
            onClick={onClose}
            className="flex-1 theme-border theme-text-secondary hover:theme-bg-hover"
          >
            {t('common.cancel')}
          </Button>
          <Button
            onClick={handleCreateList}
            disabled={!listName.trim() || isCreating}
            className="flex-1 bg-brand hover:bg-brand-hover text-brand-foreground"
          >
            {t(isCreating ? 'projectMode.creatingBoard' : 'lists.addModal.create')}
          </Button>
        </div>
      </Card>

    </div>
  )
}