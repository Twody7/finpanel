"""A broker's export: `xtb` and `degiro` parse it into a `Statement` (pure: no database, no
network), `resolve` finds each line's listing, `service` previews and commits the import."""
