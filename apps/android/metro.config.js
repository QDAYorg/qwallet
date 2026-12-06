// Metro: let the app import the shared wallet core from ../../packages/core and its dependencies
// from the wallet root node_modules, without making this app part of the npm workspace.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const wallet = path.resolve(__dirname, '../..')
const config = getDefaultConfig(__dirname)
config.watchFolders = [path.join(wallet, 'packages/core'), path.join(wallet, 'node_modules')]
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules'), path.join(wallet, 'node_modules')]
config.resolver.extraNodeModules = { '@qwallet/core': path.join(wallet, 'packages/core/src') }
// @ton/crypto's React Native build wants native crypto modules (expo-crypto, react-native-fast-pbkdf2); the
// browser build is plain JS (jssha) plus getRandomValues, which polyfills.ts provides. The core signs with noble.
const tonPrimitives = path.join(wallet, 'node_modules/@ton/crypto-primitives/dist/browser.js')
config.resolver.resolveRequest = (ctx, name, platform) => (name === '@ton/crypto-primitives' ? { type: 'sourceFile', filePath: tonPrimitives } : ctx.resolveRequest(ctx, name, platform))
module.exports = config
