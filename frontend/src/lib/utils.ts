import { createCn } from "cn/config"

/**
 * index.css에서 추가한 서체 단계(text-body 등)를 글자 크기로 알려 준다. 알려 주지 않으면
 * `text-link text-body`처럼 색과 크기를 함께 쓸 때 둘 중 하나가 지워진다.
 */
export const fontSizeTokens = ["hero", "display", "title", "lead", "tagline", "body", "caption", "fine", "nav"] as const

export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: [...fontSizeTokens] }] } },
})
