import { createBrowserRouter, type RouteObject } from 'react-router'
import { HomePage } from '@/pages/home/HomePage'
import { NotFoundPage, RouteErrorPage } from '@/pages/ErrorPages'
import { RootLayout } from './RootLayout'

// 개발 페이지는 개발 서버에서만 라우트에 넣는다. 운영 빌드에서는 이 분기와 import가 제거된다.
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: '_dev', lazy: { Component: async () => (await import('@/dev/DevLayout')).DevLayout },
      children: [
        { index: true, lazy: { Component: async () => (await import('@/dev/DevPages')).DevHome } },
        { path: 'auth', lazy: { Component: async () => (await import('@/dev/DevPages')).DevAuth } },
        { path: 'media', lazy: { Component: async () => (await import('@/dev/DevMedia')).DevMedia } },
        { path: 'viewer', lazy: { Component: async () => (await import('@/dev/DevViewer')).DevViewer } },
      ] }]
  : []

export function createRouter() {
  return createBrowserRouter([
    {
      Component: RootLayout,
      ErrorBoundary: RouteErrorPage,
      // 첫 화면이 지연 로딩 라우트일 때 모듈을 받는 동안 빈 화면을 둔다.
      HydrateFallback: () => null,
      children: [
        { index: true, Component: HomePage },
        // 지도 SDK와 매물 화면은 지도에 들어올 때만 내려받는다.
        { path: 'map', lazy: { Component: async () => (await import('@/pages/MapPage')).MapPage } },
        { path: 'listings/:listingId', lazy: { Component: async () => (await import('@/pages/ListingPage')).ListingPage } },
        // 등록자 화면.
        { path: 'my/listings', children: [
          { index: true, lazy: { Component: async () => (await import('@/pages/owner/MyListingsPage')).MyListingsPage } },
          { path: 'new', lazy: { Component: async () => (await import('@/pages/owner/NewListingPage')).NewListingPage } },
          { path: ':listingId', lazy: { Component: async () => (await import('@/pages/owner/ManageListingPage')).ManageListingPage } },
        ] },
        { path: 'admin/listings', lazy: { Component: async () => (await import('@/pages/admin/AdminListingsPage')).AdminListingsPage } },
        ...devRoutes,
        { path: '*', Component: NotFoundPage },
      ],
    },
  ])
}
