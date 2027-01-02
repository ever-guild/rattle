// Use the same library target for snapshot checks and release proof exports
export const ruleTarget = `load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(name = "rule")
`
