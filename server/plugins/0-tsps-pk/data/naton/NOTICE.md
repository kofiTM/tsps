# Naton1's NH model

`FineTunedNh.json` and `FineTunedNh.bin` are the trained NH policy from
[naton1/osrs-pvp-reinforcement-learning](https://github.com/Naton1/osrs-pvp-reinforcement-learning)
(`pvp-ml/models/FineTunedNh.zip`), exported for JavaScript: the observation normalizer, the actor's
layers and its 12 action heads, as float32 weights with their layout. The critic isn't included.

pvp-ml is licensed under the GNU General Public License v3.0, and so are these weights and the
add-on's port of its environment and policy (`population/naton.js`, `population/natonModel.js`).
Using them in this private world is fine; anyone shipping them to others must do so under the GPL.
