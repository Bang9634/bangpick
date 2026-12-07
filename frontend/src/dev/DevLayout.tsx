import { Outlet } from 'react-router'
import './dev.css'

export function DevLayout() {
  return (
    <main className="dev-page">
      <Outlet />
    </main>
  )
}
