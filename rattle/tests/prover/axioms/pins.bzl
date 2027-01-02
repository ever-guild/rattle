# SPDX-License-Identifier: Apache-2.0

"""Rattle enables nat, char and string. The standalone library enables only nat."""

LOGIC_DIGIT = "Postulates.digit=sha256:a9d6d89175503446f73ed416acf1469c140ff5d6f902c4817e858bc22253a41b"

# The two crates share the contract profile but load different plugins
# for their proofs. Each contract file records all three pins. Both the
# test harness and classical read these files and need the complete list.
DIGITS = [
    "Postulates.digit=sha256:583fce1bb5bce39f3979c310fb0fe52516eff3b92095c2ee24939ac90681b0c7",
    "Postulates.digit=sha256:d5c8243fa576478b85492d15ed5687ab7d65142c1ca82a6ed350e308166c5e7c",
    "Postulates.digit=sha256:72a39858cfb2a593be5361b41ccc2ed919fc2f1b154f4a8fab4ee1b9ab81eacb",
]

# The final check loads the program and the crates it quotes. Only the
# test harness pulls in the standard library.
DIGITS_TEST = DIGITS + [
    "Postulates.digit=sha256:a00289f72465067545e7fb5693782ecbb7cd81de41757d9bc555408e08399280",
]

CLASSICAL = DIGITS + [
    "Postulates.digit=sha256:19b8544a7bed2f899517bcf6ddf3d7fee16fd2a293a9d465a170b31428b36fce",
    "Postulates.digit=sha256:cc02cf68a6e4b567a1a86a070ca982dba192602e659d93b67b1fca4a58bc7ba8",
    "Postulates.digit=sha256:dd77fc92f4b7e3a195352e777f893a7044af91de0ad10638c3ed6788d78847ad",
]
