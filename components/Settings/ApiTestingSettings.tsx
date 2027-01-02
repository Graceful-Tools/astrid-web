"use client"

import { OAuthAPITester } from "@/components/oauth-api-tester"
import { SettingsColumn } from "./SettingsColumn"

interface ApiTestingSettingsProps {
  onNavigate: (page: string) => void
}

export default function ApiTestingSettings({ onNavigate }: ApiTestingSettingsProps) {
  return (
    <div className="p-2 sm:p-4">
      <SettingsColumn>
        <OAuthAPITester />
      </SettingsColumn>
    </div>
  )
}
