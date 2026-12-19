// Moves the QA boot source into the dist folder unchanged (it is a classic
// script that must run before the module bundle).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(process.cwd(), 'scripts', '_qa-boot.src.js'))
writeFileSync(join(process.cwd(), 'dist', '__reel-qa-boot.js'), src)
console.log('wrote dist/__reel-qa-boot.js')
