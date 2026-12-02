import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('AniXTwo ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      let displayMessage = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          displayMessage = `Data sync error (${parsed.operationType || 'read'}): ${parsed.error}`;
        }
      } catch {
        // plain message
      }

      return (
        <div className="min-h-screen bg-[#04140E] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full p-4 text-center space-y-4">
            <h1 className="font-display text-2xl font-semibold text-white">Something went wrong</h1>
            <p className="text-sm text-slate-400 leading-relaxed">{displayMessage}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.assign('/');
              }}
              className="inline-flex items-center justify-center p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
            >
              Return Home
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
