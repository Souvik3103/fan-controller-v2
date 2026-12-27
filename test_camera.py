import unittest
from unittest.mock import MagicMock, patch

import camera


class CameraTests(unittest.TestCase):
    def test_media_server_session_locations(self):
        expected = "/whep/cam/whep/abc-123"
        self.assertEqual(camera.session_path("/cam/whep/abc-123"), expected)
        self.assertEqual(camera.session_path(expected), expected)
        self.assertIsNone(camera.session_path("/cam/whep/../other"))
        self.assertIsNone(camera.session_path(None))

    def test_light_requires_configuration(self):
        with patch.object(camera, "LED_GPIO_PIN", ""):
            light = camera.CameraLight()
            self.assertFalse(light.state()["configured"])
            with self.assertRaises(ValueError):
                light.set(True)

    def test_light_rejects_fan_pin(self):
        with patch.object(camera, "LED_GPIO_PIN", str(camera.GPIO_PIN)):
            with self.assertRaises(ValueError):
                camera.CameraLight().set(True)

    def test_light_lifecycle(self):
        device = MagicMock()
        device.is_active = True
        with patch.object(camera, "LED_GPIO_PIN", "22"), \
             patch.object(camera, "GPIO_PIN", 17), \
             patch("gpiozero.OutputDevice", return_value=device):
            light = camera.CameraLight()
            self.assertTrue(light.set(True)["on"])
            device.on.assert_called_once()
            light.close()
            device.off.assert_called_once()
            device.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
