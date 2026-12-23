// Loads every theme file, so adding one is all it takes to add a theme. Its file name is its name.
const files = import.meta.glob('./themes/*.css', { eager: true })

export const THEMES = Object.keys(files).map((file) => file.replace(/^.*\/(.*)\.css$/, '$1'))
