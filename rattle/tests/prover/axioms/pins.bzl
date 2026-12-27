# SPDX-License-Identifier: Apache-2.0

"""Rattle enables nat, char and string. The standalone library enables only nat."""

LOGIC_DIGIT = "Postulates.digit=sha256:a9d6d89175503446f73ed416acf1469c140ff5d6f902c4817e858bc22253a41b"

# The contracts and the proof load different plugins. Only the two
# contracts checks for digits use the same set of plugins.
_DIGITS_CONTRACTS = "Postulates.digit=sha256:583fce1bb5bce39f3979c310fb0fe52516eff3b92095c2ee24939ac90681b0c7"

_DIGITS_PROOF = "Postulates.digit=sha256:d5c8243fa576478b85492d15ed5687ab7d65142c1ca82a6ed350e308166c5e7c"

DIGITS_TEST = [
    _DIGITS_CONTRACTS,
    "Postulates.digit=sha256:72a39858cfb2a593be5361b41ccc2ed919fc2f1b154f4a8fab4ee1b9ab81eacb",
]

# rattle_library creates digits and digits.tests with the same list.
# The harness uses only digits.tests. Classical imports digits.
DIGITS = DIGITS_TEST + [_DIGITS_PROOF]

CLASSICAL = [
    _DIGITS_CONTRACTS,
    _DIGITS_PROOF,
    "Postulates.digit=sha256:19b8544a7bed2f899517bcf6ddf3d7fee16fd2a293a9d465a170b31428b36fce",
    "Postulates.digit=sha256:cc02cf68a6e4b567a1a86a070ca982dba192602e659d93b67b1fca4a58bc7ba8",
]
