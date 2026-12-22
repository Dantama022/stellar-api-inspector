# Asset compatibility matrix

`inspectAssetCompatibilityMatrix` evaluates several issued assets against a
versioned application profile using read-only Horizon lookups. The report keeps
application compatibility separate from optional account trustline readiness.

Profiles can allow asset codes and issuers and constrain issuer authorization
flags. Unsupported authorization features are warnings, because an application
may still be able to support the asset with an explicit policy decision. Missing
Horizon evidence is inconclusive, not a pass. A compatible result is not a
guarantee that a future payment or trade will succeed.
