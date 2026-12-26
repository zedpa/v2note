'use client'

import { useTheme } from 'next-themes'
import { Toaster as Sonner } from 'sonner'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

type ToasterProps = React.ComponentProps<typeof Sonner>

let modalHost: HTMLElement | null = null
const hostListeners = new Set<() => void>()

/** Keep toast actions within the active modal's focus and pointer boundary. */
export function setToastModalHost(host: HTMLElement | null) {
  modalHost = host
  for (const listener of hostListeners) listener()
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme()
  const [container, setContainer] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const element = document.createElement('div')
    const place = () => (modalHost ?? document.body).appendChild(element)
    place()
    hostListeners.add(place)
    setContainer(element)
    return () => {
      hostListeners.delete(place)
      element.remove()
    }
  }, [])

  return container && createPortal(
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            'group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg',
          description: 'group-[.toast]:text-muted-foreground',
          actionButton:
            'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
          cancelButton:
            'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
        },
      }}
      {...props}
    />,
    container,
  )
}

export { Toaster }
