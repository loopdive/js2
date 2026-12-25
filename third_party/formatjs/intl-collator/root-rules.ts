// js2: the collations that every language has.
import readRules from '#data/collation-rules.json'
import {collationRules} from '#packages/intl-collator/tailoring.js'

const {eor, search} = readRules()
collationRules.root = {eor: () => eor, search: () => search}
