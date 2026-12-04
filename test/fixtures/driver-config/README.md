# Shared driver-config cases

These fixtures mirror `schemas/tests/` in the VideoIPath External Drivers repository. They cover optional `deviceHealth`, v2 input constraints and v3 standby declarations, including the legacy lock protocol. `test/driver-config-contract.test.js` runs the declaration and value cases against Hub's own validator.

To update, copy the corresponding fixture files from the repository and run `npm test`. Hub keeps its released code `out_of_range` for integers; the test reads it as the contract's `below_minimum` or `above_maximum`.
