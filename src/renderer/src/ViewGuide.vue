<script setup lang="ts">
import { computed } from 'vue'
import type { ViewOrientation } from './viewport'
import { niceScale } from '../../shared/pathAnalysis'
const props = defineProps<{ orientation?: ViewOrientation; unit: string }>()
const scale = computed(() => niceScale(props.orientation?.unitsPerPixel ?? 0))
</script>
<template>
  <div class="view-guide" aria-label="坐标方向与比例尺">
    <svg class="axis-svg" width="144" height="144" viewBox="0 0 144 144" aria-label="XYZ 坐标方向">
      <defs><marker v-for="(color, i) in ['#ff5555','#55c52b','#199aff']" :id="'axis-arrow-' + i" :key="i" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="6" refX="8" refY="3" orient="auto"><path d="M0,0 L9,3 L0,6 Z" :fill="color" style="stroke:none" /></marker></defs>
      <g v-for="(axis, i) in orientation?.axes" :key="i">
        <line x1="72" y1="72" :x2="72 + axis[0]*50" :y2="72 + axis[1]*50" :stroke="['#ff5555','#55c52b','#199aff'][i]" stroke-width="1.4" :marker-end="'url(#axis-arrow-' + i + ')'" />
        <text :x="72 + axis[0]*64" :y="76 + axis[1]*64" stroke="none" :fill="['#ff5555','#55c52b','#199aff'][i]" text-anchor="middle">{{ ['X','Y','Z'][i] }}</text>
      </g>
    </svg>
    <div class="scale-line" :style="{ width: scale.pixels + 'px' }"></div>
    <small>{{ Number(scale.length.toPrecision(4)) }} {{ unit }} <span title="正交投影平面内的距离">· 投影比例尺</span></small>
  </div>
</template>
<style scoped>
.view-guide { position:absolute;z-index:2;left:15px;bottom:57px;pointer-events:none;color:#d7e8ed; }
.scale-line { border:1px solid #b7cbd3;border-top:0;height:5px; }
.axis-svg { display:block;stroke:none;fill:none; }
small { font-size:11px; } small span { color:#8da1ac; } text {font-size:12px;font-weight:500;}
</style>
