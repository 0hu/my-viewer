import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // 빌드 결과물이 파일을 "현재 폴더 기준"으로 찾게 한다.
  // 그래서 user.github.io/my-viewer/ 같은 하위 폴더에 올려도 동작한다.
  base: './',
  plugins: [react()],
})
