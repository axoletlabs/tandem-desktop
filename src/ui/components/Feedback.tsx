import { CircleAlert, Film, Search } from 'lucide-react'

interface FeedbackProps {
  title: string
  message?: string
  kind?: 'error' | 'empty' | 'search'
  action?: { label: string; run: () => void }
}

export function Feedback({ title, message, kind = 'empty', action }: FeedbackProps) {
  const Icon = kind === 'error' ? CircleAlert : kind === 'search' ? Search : Film
  return (
    <div className={`feedback feedback--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon aria-hidden="true" size={24} strokeWidth={1.5} />
      <h2>{title}</h2>
      {message && <p>{message}</p>}
      {action && <button className="control" onClick={action.run}>{action.label}</button>}
    </div>
  )
}
