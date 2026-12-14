import { setTheme, useTheme, type ThemeChoice } from '../lib/theme.ts'
import { Card, PageHeader, SegmentedControl, type SegmentedOption } from '../ui/index.ts'
import styles from './SettingsPage.module.css'

const themeOptions: ReadonlyArray<SegmentedOption<ThemeChoice>> = [
  { value: 'system', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export default function SettingsPage() {
  const theme = useTheme()
  return (
    <>
      <PageHeader title="Settings" description="How the app looks and works for this business." />
      <Card title="Appearance" description="Automatic follows this device. The choice is kept on this device only.">
        <div className={styles.row}>
          <SegmentedControl label="Appearance" options={themeOptions} value={theme} onChange={setTheme} />
        </div>
      </Card>
    </>
  )
}
