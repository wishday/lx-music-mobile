import * as list from './list'
import * as dislike from './dislike'
import * as source from './source' // fork: source sync
// export * as theme from './theme'


export const callObj = Object.assign({},
  list.handler,
  dislike.handler,
  source.handler, // fork: source sync
)


export const modules = {
  list,
  dislike,
  source, // fork: source sync
}

export const featureVersion = {
  list: 1,
  dislike: 1,
  source: 1, // fork: source sync
} as const
