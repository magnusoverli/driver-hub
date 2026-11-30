# Shared driver-config cases

These fixtures mirror `Drivers/schemas/tests/` in the VideoIPath External Drivers repository. They cover the optional `deviceHealth` declaration and the schemaVersion 2 input constraints: which declarations are valid, and which reason codes each effective value produces. `test/driver-config-contract.test.js` runs every case against Hub's own validator.

To update, copy both files from the repository again and run `npm test`. Hub keeps its released code `out_of_range` for integers; the test reads it as the contract's `below_minimum` or `above_maximum`.
