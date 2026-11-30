"use strict";
// Naton1's trained NH policy (naton1/osrs-pvp-reinforcement-learning's pvp-ml, GPL-3.0) run in
// JavaScript, so tsps needs no Python or model server: the weights exported from pvp-ml
// (data/naton/<model>.json for the layout, <model>.bin for the float32 weights) and the actor's
// forward pass as pvp_ml/ppo/policy.py does it. The observations are normalized by the model's own
// running statistics (clipped), go through the hidden layers and a ReLU, and each of the 12 action
// heads takes those plus the earlier heads' choices (one-hot, normalized), masked by the game's
// action masks and the heads' dependencies, then sampled (or the most likely, deterministic).
const fs = require("node:fs");
const path = require("node:path");

function loadNatonModel(dir, name = "FineTunedNh") {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"));
  const bytes = fs.readFileSync(path.join(dir, `${name}.bin`));
  // A copy, so the floats sit on a 4-byte boundary whatever Node's buffer pool does.
  const floats = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const tensor = ({ offset, shape }) => ({ data: floats.subarray(offset, offset + shape.reduce((a, b) => a * b, 1)), shape });
  const layers = (list) => list.map((layer) => (layer.type === "linear" ? { type: "linear", weight: tensor(layer.weight), bias: tensor(layer.bias) } : layer));
  const sizes = manifest.actionHeadSizes;
  const obsMean = tensor(manifest.obs.mean).data;
  const obsVar = tensor(manifest.obs.var).data;
  const actionMean = tensor(manifest.actionMean).data;
  const actionVar = tensor(manifest.actionVar).data;
  const extractor = layers(manifest.extractor ?? []);
  const hidden = layers(manifest.hidden);
  const heads = manifest.heads.map(layers);
  const dependencies = manifest.dependencies ?? {};
  const offsets = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));

  function linear({ weight, bias }, x) {
    const [out, size] = weight.shape;
    const w = weight.data;
    const y = new Float32Array(out);
    for (let o = 0; o < out; o++) {
      let sum = bias.data[o];
      const row = o * size;
      for (let i = 0; i < size; i++) sum += w[row + i] * x[i];
      y[o] = sum;
    }
    return y;
  }
  const relu = (x) => x.map((v) => (v > 0 ? v : 0));
  const gelu = (x) => x.map((v) => 0.5 * v * (1 + erf(v / Math.SQRT2)));
  function run(list, x) {
    for (const layer of list) {
      if (layer.type === "linear") x = linear(layer, x);
      else if (layer.type === "relu") x = relu(x);
      else if (layer.type === "tanh") x = x.map(Math.tanh);
      else if (layer.type === "gelu") x = gelu(x);
    }
    return x;
  }

  /** Whether head `head`'s choices are allowed by what the earlier heads chose (policy.py). */
  function dependencyMask(head, actions) {
    const mask = new Array(sizes[head]).fill(true);
    for (const [choice, rule] of Object.entries(dependencies[head] ?? {})) {
      let allowed = true;
      for (const [h, a] of rule.require_all ?? []) allowed = allowed && actions[h] === a;
      if (rule.require_any) allowed = allowed && rule.require_any.some(([h, a]) => actions[h] === a);
      for (const [h, a] of rule.require_none ?? []) allowed = allowed && actions[h] !== a;
      mask[Number(choice)] = allowed;
    }
    return mask;
  }

  /** One decision: 12 action indices for 176 observations and the game's masks (an array of
   *  booleans per head). `deterministic`: true, false or one per head. Also the probabilities. */
  function predict(obs, masks, { deterministic = false, random = Math.random } = {}) {
    let x = Float32Array.from(obs);
    if (manifest.normalizedObservations) {
      const { epsilon, clipLower, clipUpper } = manifest.obs;
      x = x.map((v, i) => Math.min(clipUpper, Math.max(clipLower, (v - obsMean[i]) / Math.sqrt(obsVar[i] + epsilon))));
    }
    x = run(extractor, x);
    const features = relu(run(hidden, x));
    const actions = [];
    const probabilities = [];
    for (let head = 0; head < sizes.length; head++) {
      let input = features;
      if (manifest.autoregressive && head > 0) {
        const previous = new Float32Array(offsets[head]);
        actions.forEach((action, h) => {
          previous[offsets[h] + action] = 1;
        });
        const chosen = manifest.normalizeAutoregressive
          ? previous.map((v, i) => Math.max(-5, Math.min(5, (v - actionMean[i]) / Math.sqrt(actionVar[i] + 1e-8))))
          : previous;
        input = new Float32Array(features.length + chosen.length);
        input.set(features);
        input.set(chosen, features.length);
      }
      if (manifest.appendFutureMasks && head < sizes.length - 1) {
        // pvp-ml appends the flattened masks from offset + 1 on (its own slicing).
        const flat = masks.flat().map((v) => (v ? 1 : 0));
        const future = flat.slice(offsets[head] + 1);
        const joined = new Float32Array(input.length + future.length);
        joined.set(input);
        joined.set(future, input.length);
        input = joined;
      }
      const logits = run(heads[head], input);
      const fromDeps = dependencyMask(head, actions);
      const mask = logits.map((_, i) => (masks[head]?.[i] !== false) && fromDeps[i]);
      if (!mask.some(Boolean)) mask[0] = true;
      // Softmax of the masked logits (the masked ones 1e8 down, as policy.py does).
      const masked = Array.from(logits, (v, i) => (mask[i] ? v : v - 1e8));
      const top = Math.max(...masked);
      const exps = masked.map((v) => Math.exp(v - top));
      const total = exps.reduce((a, b) => a + b, 0);
      const probs = exps.map((v) => v / total);
      const greedy = Array.isArray(deterministic) ? deterministic[head] : deterministic;
      let action = 0;
      if (greedy) {
        action = probs.indexOf(Math.max(...probs));
      } else {
        let roll = random();
        action = probs.length - 1;
        for (let i = 0; i < probs.length; i++) {
          if ((roll -= probs[i]) < 0) {
            action = i;
            break;
          }
        }
        if (!mask[action]) action = probs.indexOf(Math.max(...probs));
      }
      actions.push(action);
      probabilities.push(probs);
    }
    return { action: actions, probs: probabilities };
  }

  return { name: manifest.model ?? name, predict, sizes };
}

// erf for GELU (Abramowitz and Stegun 7.1.26), only used if a model has GELU layers.
function erf(x) {
  const sign = Math.sign(x);
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return sign * y;
}

module.exports = { loadNatonModel };
