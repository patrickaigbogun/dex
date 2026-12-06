import React, { useEffect, useState } from 'react'
import { api } from '../../lib/auth'

export default function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    api.auth.me.get().then((res) => {
      if (!res.ok) {
        window.location.href = '/login'
      } else {
        setChecking(false)
      }
    })
  }, [])

  if (checking) {
    return <div className="p-8 text-gray-500">Checking authentication...</div>
  }

  return <>{children}</>
}
