import { useEffect, useRef, type ReactNode } from 'react'

export default function MasterPipelineDialog({ title, onClose, drawer, children }: {
  title: string
  onClose: () => void
  drawer?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog ref={ref} aria-label={title} className={drawer ? 'master-dialog master-drawer' : 'master-dialog'}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <header className="master-dialog-header">
      <h2>{title}</h2>
      <button type="button" className="crm-secondary-btn" onClick={onClose}>Close</button>
    </header>
    {children}
  </dialog>
}
