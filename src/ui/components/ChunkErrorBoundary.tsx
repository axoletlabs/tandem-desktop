import { Component } from 'react'
import type { ReactNode } from 'react'
import { Feedback } from './Feedback'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
}

interface State {
  failed: boolean
}

/** Catches dynamic chunk load errors (for example offline after a deploy) without blanking the app. */
export class ChunkErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  private surface: HTMLElement | null = null

  private takeFocus = (element: HTMLElement | null) => {
    if (element && element !== this.surface) {
      this.surface = element
      element.focus({ preventScroll: true })
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <section className="player-surface" role="dialog" aria-modal="true" aria-label={this.props.title} tabIndex={-1} ref={this.takeFocus}>
          <div className="player-feedback">
            <Feedback
              kind="error"
              title={`${this.props.title} could not load`}
              message="Check your connection or reload Tandem to get the latest version."
              action={{ label: 'Close', run: this.props.onClose }}
            />
          </div>
        </section>
      )
    }
    return this.props.children
  }
}
