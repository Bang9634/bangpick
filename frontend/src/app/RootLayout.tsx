import { Outlet } from 'react-router'

/** 모든 화면의 공통 틀. 헤더·내비게이션은 화면 설계가 정해지면 여기에 추가한다. */
export function RootLayout() {
  return (
    <div className="min-h-svh">
      <Outlet />
    </div>
  )
}
