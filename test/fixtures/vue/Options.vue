<template>
  <p>{{ t('Options API text') }}</p>
  <p v-if="ok">{{ t(dynamicKey) }}</p>
</template>

<script>
import { useLoqua } from "@loqua/vue";

export default {
  setup() {
    const t = useLoqua();
    return { t, msg: t("From setup()") };
  },
};
</script>
